// Interactive preview of the same posed mesh used by the full-quality renderer.
// The backend supplies one lit sRGB sample per triangle and a fitted camera.
const SIZE: usize = 512;
const BG: [u8; 4] = [0x26, 0x1c, 0x16, 255];
type Vec3 = [f32; 3];

struct Triangle {
    points: [Vec3; 3],
    bgra: [u8; 4],
}

pub struct Mesh {
    triangles: Vec<Triangle>,
    distance: f32,
    focal: f32,
}

fn dot(a: Vec3, b: Vec3) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

impl Mesh {
    // VSP1: target xyz, distance and vertical FOV, then XYZ x 3 + RGBA per face.
    pub fn parse(data: &[u8]) -> Result<Self, String> {
        let invalid = "Некорректные данные сетки предпросмотра";
        if data.len() < 24 || &data[..4] != b"VSP1" || (data.len() - 24) % 40 != 0 {
            return Err(invalid.into());
        }
        let float =
            |bytes: &[u8], i: usize| f32::from_le_bytes(bytes[i..i + 4].try_into().unwrap());
        let target = [float(data, 4), float(data, 8), float(data, 12)];
        let distance = float(data, 16);
        let fov = float(data, 20);
        if !target.iter().all(|v| v.is_finite())
            || !distance.is_finite()
            || distance <= 0.0
            || !(0.0 < fov && fov < 180.0)
        {
            return Err(invalid.into());
        }
        let mut triangles = Vec::with_capacity((data.len() - 24) / 40);
        for row in data[24..].chunks_exact(40) {
            let points = std::array::from_fn(|i| {
                std::array::from_fn(|k| float(row, i * 12 + k * 4) - target[k])
            });
            if !points.iter().flatten().all(|v| v.is_finite()) {
                return Err(invalid.into());
            }
            if row[39] != 0 {
                triangles.push(Triangle {
                    points,
                    bgra: [row[38], row[37], row[36], row[39]],
                });
            }
        }
        Ok(Self {
            triangles,
            distance,
            focal: SIZE as f32 * 0.5 / (fov.to_radians() * 0.5).tan(),
        })
    }

    pub fn render(&self, yaw: f64, pitch: f64, zoom: f64) -> Vec<u8> {
        let (sy, cy) = (yaw.to_radians() as f32).sin_cos();
        let (sp, cp) = (pitch.to_radians() as f32).sin_cos();
        let right = [-cy, 0.0, -sy];
        let up = [-sp * sy, cp, sp * cy];
        let forward = [-cp * sy, -sp, cp * cy];
        let focal = self.focal * zoom as f32;
        let center = SIZE as f32 * 0.5;
        let mut pixels = BG.repeat(SIZE * SIZE);
        let mut depth = vec![0.0; SIZE * SIZE];
        let mut glass = Vec::new();
        for tri in &self.triangles {
            let points = tri.points.map(|p| {
                let z = self.distance + dot(p, forward);
                let scale = focal / z;
                [
                    center + dot(p, right) * scale,
                    center - dot(p, up) * scale,
                    z,
                ]
            });
            let [a, b, c] = points;
            if points.iter().any(|v| v[2] <= 0.001)
                || (b[0] - a[0]) * (c[1] - a[1]) >= (b[1] - a[1]) * (c[0] - a[0])
            {
                continue;
            }
            if tri.bgra[3] == 255 {
                fill(points, tri.bgra, &mut pixels, &mut depth);
            } else {
                glass.push((a[2] + b[2] + c[2], points, tri.bgra));
            }
        }
        // Approximate translucent layers back-to-front only while dragging.
        glass.sort_unstable_by(|a, b| b.0.total_cmp(&a.0));
        for (_, points, color) in glass {
            fill(points, color, &mut pixels, &mut depth);
        }
        pixels
    }
}

fn fill([a, b, c]: [Vec3; 3], color: [u8; 4], pixels: &mut [u8], depth: &mut [f32]) {
    let bounds = |k: usize| {
        let low = a[k].min(b[k]).min(c[k]).floor() as usize;
        let high = a[k].max(b[k]).max(c[k]).ceil() as usize;
        (low, high.min(SIZE))
    };
    let (left, right) = bounds(0);
    let (top, bottom) = bounds(1);
    if left >= right || top >= bottom {
        return;
    }
    // Fixed-point edge tests give shared diagonals exactly one owner even for glass.
    let coord = |v: f32| (v * 256.0).round().clamp(-268435456.0, 268435456.0) as i64;
    let xy = |p: Vec3| [coord(p[0]), coord(p[1])];
    let [p, q, r] = [a, b, c].map(xy);
    let edge = |u: [i64; 2], v: [i64; 2]| {
        let dx = v[0] - u[0];
        let dy = v[1] - u[1];
        let x = left as i64 * 256 + 128 - u[0];
        let y = top as i64 * 256 + 128 - u[1];
        (
            dy * x - dx * y,
            dy * 256,
            -dx * 256,
            i64::from(dy < 0 || (dy == 0 && dx > 0)),
        )
    };
    let (mut wa, ax, ay, ea) = edge(q, r);
    let (mut wb, bx, by, eb) = edge(r, p);
    let (mut wc, cx, cy, ec) = edge(p, q);
    let area = (wa + wb + wc) as f32;
    if area <= 0.0 {
        return;
    }
    let [za, zb, zc] = [a, b, c].map(|v| 1.0 / (v[2] * area));
    for y in top..bottom {
        let (mut u, mut v, mut w) = (wa, wb, wc);
        for i in y * SIZE + left..y * SIZE + right {
            if u >= ea && v >= eb && w >= ec {
                let z = u as f32 * za + v as f32 * zb + w as f32 * zc;
                if z > depth[i] {
                    let pixel = &mut pixels[4 * i..4 * i + 4];
                    if color[3] == 255 {
                        depth[i] = z;
                        pixel.copy_from_slice(&color);
                    } else {
                        let alpha = color[3] as u32;
                        for k in 0..3 {
                            pixel[k] =
                                ((pixel[k] as u32 * (255 - alpha) + color[k] as u32 * alpha + 127)
                                    / 255) as u8;
                        }
                    }
                }
            }
            u += ax;
            v += bx;
            w += cx;
        }
        wa += ay;
        wb += by;
        wc += cy;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn header() -> Vec<u8> {
        let mut bytes = b"VSP1".to_vec();
        for value in [4.0_f32, 0.0, 0.0, 4.0, 90.0] {
            bytes.extend(value.to_le_bytes());
        }
        bytes
    }

    fn square(bytes: &mut Vec<u8>, z: f32, rgba: [u8; 4]) {
        for [x, y] in [
            [3.0_f32, -1.0_f32],
            [3.0, 1.0],
            [5.0, 1.0],
            [3.0, -1.0],
            [5.0, 1.0],
            [5.0, -1.0],
        ] {
            for f in [x, y, z] {
                bytes.extend(f.to_le_bytes());
            }
            if (bytes.len() - 24) % 40 == 36 {
                bytes.extend(rgba);
            }
        }
    }
    fn pixel(img: &[u8], x: usize, y: usize) -> &[u8] {
        let i = (y * SIZE + x) * 4;
        &img[i..i + 4]
    }

    #[test]
    fn projection_zoom_depth_and_culling() {
        let mut b = header();
        square(&mut b, 0.0, [255, 0, 0, 255]);
        square(&mut b, 1.0, [0, 0, 255, 255]);
        let mesh = Mesh::parse(&b).unwrap();
        let img = mesh.render(0.0, 0.0, 1.0);
        assert_eq!(img.len(), SIZE * SIZE * 4);
        assert_eq!(pixel(&img, 256, 256), [0, 0, 255, 255]);
        assert_eq!(pixel(&img, 356, 256), BG);
        assert_eq!(
            pixel(&mesh.render(0.0, 0.0, 2.0), 356, 256),
            [0, 0, 255, 255]
        );
        assert_eq!(mesh.render(180.0, 0.0, 1.0), BG.repeat(SIZE * SIZE));
        assert_ne!(img, mesh.render(30.0, 20.0, 1.0));
    }

    #[test]
    fn translucent_diagonal_is_blended_exactly_once() {
        let mut b = header();
        square(&mut b, 0.0, [0, 255, 0, 128]);
        square(&mut b, 1.0, [0, 0, 255, 255]);
        square(&mut b, 2.0, [255, 0, 0, 128]);
        let img = Mesh::parse(&b).unwrap().render(0.0, 0.0, 1.0);
        for k in 220..290 {
            assert_eq!(pixel(&img, k, k), [127, 128, 0, 255]);
        }
    }

    #[test]
    fn rejects_invalid_packets() {
        let mut bytes = header();
        square(&mut bytes, 0.0, [0; 4]);
        for n in [0, 23, 27, bytes.len() - 1] {
            assert!(Mesh::parse(&bytes[..n]).is_err());
        }
        bytes[24..28].copy_from_slice(&f32::NAN.to_le_bytes());
        assert!(Mesh::parse(&bytes).is_err());
    }
}

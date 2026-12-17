// All angular frequencies are integral so wrapping the last frame is seamless.
export function auraGeometry(spec,t,quad,random) {
  const tau = 2*Math.PI;
  const {rings,sparks,shards,height,radius} = spec;
  const polar = (a,r,h) => [Math.cos(a)*r,h,Math.sin(a)*r];
  const phase = tau*t;
  for (let j=0;j<rings;j++) {
    const r = 1/(1+0.16*j);
    const y = 0.015+0.012*j;
    const sign = j%2 ? -1 : 1;
    const width = j ? 0.016 : 0.028;
    for (let k=0;k<48;k++) {
      const a = k*tau/48+sign*phase;
      const b = a+tau/48*(j%2 ? 0.64 : 1);
      quad(polar(a,r,y),polar(b,r,y),polar(b,r-width,y),polar(a,r-width,y),
        j%2 ? 2 : 0,0.65+0.20*Math.cos(6*a-2*phase));
      if (!j && k%4===0) {
        const c = a+tau/96;
        quad(polar(c-0.045,r,y),polar(c,1.14,y),polar(c+0.045,r,y),polar(c,0.91,y),1,0.9);
      }
    }
  }
  for (let j=0;j<shards;j++) {
    const a = phase+tau*j/shards;
    const h = 0.24+0.10*Math.sin(phase*2+3*a);
    const r = 0.95+0.07*Math.sin(a*2-phase);
    const p = (angle,dy) => polar(a+angle,r,h+dy);
    // Hollow diamond glyphs face outwards around the character.
    for (const sign of [-1,1]) {
      quad(p(0,0.14),p(sign*0.072,0),p(sign*0.043,0),p(0,0.076),0,1);
      quad(p(0,-0.14),p(sign*0.072,0),p(sign*0.043,0),p(0,-0.076),1,0.95);
    }
    quad(p(0,0.042),p(0.022,0),p(0,-0.042),p(-0.022,0),2,1);
  }
  for(let j=0;j<sparks;j++) {
    const u = (random()+t)%1;
    const a = tau*random()-phase;
    const r = 0.65+0.48*random();
    const h = u*height/radius;
    const fade = Math.sin(Math.PI*u);
    const w = (0.008+0.022*random())*fade;
    const p = (da,dy) => polar(a+da*w,r,h+dy*w);
    quad(p(0,2),p(1,0),p(0,-3),p(-1,0),j%3,fade);
  }
}

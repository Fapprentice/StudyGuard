// Render once per selection. Native buffer looping keeps time even when the HUD is hidden.
export function focusLoop(ctx, mode) {
  if (!['piano','lofi','rain','forest','sea','beats'].includes(mode)) throw new RangeError('未知专注音源');
  const rate = 24000, tau = 2 * Math.PI;
  const length = rate * (mode === 'beats' ? 1 : 48);
  const buffer = ctx.createBuffer(mode === 'beats' ? 2 : 1, length, rate);
  const samples = buffer.getChannelData(0);
  if (mode === 'beats') {
    const right = buffer.getChannelData(1);
    for (let i = 0; i < length; i++) {
      samples[i] = .065 * Math.sin(tau * 200 * i / rate);
      right[i] = .065 * Math.sin(tau * 240 * i / rate);
    }
    return buffer;
  }

  function add(at, duration, wave) {
    const offset = Math.round(at * rate);
    for (let i = 0; i < duration * rate; i++) {
      const t = i / rate;
      samples[(offset + i) % length] += wave(t) * Math.min(1, t * 140, (duration - t) * 25);
    }
  }
  const noise = () => Math.random() * 2 - 1;
  if (mode === 'piano' || mode === 'lofi') {
    const chords = [[48,55,64,71],[43,55,62,69],[45,52,60,67],[41,53,60,64],
      [50,57,65,72],[43,53,59,67],[40,52,59,67],[41,55,60,69]];
    const lofi = mode === 'lofi';
    for (let bar = 0; bar < 16; bar++) {
      const chord = chords[bar % 8];
      const pattern = bar < 8 ? [0,1,2,3,2,1,3,2] : [0,2,1,3,1,2,3,1];
      pattern.forEach((degree, step) => {
        const pitch = chord[degree] + (step === 6 && bar % 2 ? 12 : 0);
        const w = tau * 440 * 2 ** ((pitch - 69) / 12);
        const at = 3 * bar + step * .375 + (lofi && step % 2 ? .065 : 0);
        add(at, 3, t => (step ? .11 : .16) * Math.exp(-1.85 * t) *
          (Math.sin(w*t) + .28*Math.sin(2.001*w*t)*Math.exp(-3*t) + .1*Math.sin(3.004*w*t)*Math.exp(-6*t)));
      });
      if (lofi) {
        for (const beat of [0, 1.5, 1.93]) add(bar*3 + beat, .38, t => .27*Math.sin(tau*(52*t-.65*Math.exp(-45*t)))*Math.exp(-12*t));
        for (const beat of [.75, 2.25]) add(bar*3 + beat, .24, t => .09*noise()*Math.exp(-19*t));
        for (let step = 0; step < 8; step++) add(bar*3 + step*.375, .08, t => .045*noise()*Math.exp(-55*t));
      }
    }
  } else {
    let wind = 0;
    add(0, 48, t => {
      wind = .965 * wind + .035 * noise();
      if (mode === 'sea') return (.65*wind + .04*noise()) * (.56 + .36*Math.sin(tau*t/8) + .08*Math.sin(tau*t/3));
      return mode === 'rain' ? .07*noise() + .24*wind : .32*wind + .009*noise();
    });
    if (mode === 'rain') {
      for (let n = 0; n < 1800; n++) add(Math.random()*48, .09, t => .16*noise()*Math.exp(-65*t));
    } else if (mode === 'forest') {
      for (let n = 0; n < 14; n++) {
        const at = n*3.4 + Math.random()*1.8, hz = 1350 + Math.random()*1200;
        for (const gap of [0,.23,.52]) add(at+gap, .17, t => .046*Math.sin(Math.PI*t/.17)*Math.sin(tau*((hz+gap*400)*t+1500*t*t)));
      }
    }
  }
  return buffer;
}

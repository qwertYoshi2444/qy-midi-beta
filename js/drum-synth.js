const kit = { schemaVersion: 1, instruments: {"35":{"name":"アコースティック・バスドラム","shortName":"Kick A"},"36":{"name":"バスドラム1","shortName":"Kick B"},"37":{"name":"サイドスティック","shortName":"Side"},"38":{"name":"アコースティック・スネア","shortName":"Snare A"},"39":{"name":"ハンドクラップ","shortName":"Clap"},"40":{"name":"エレクトリック・スネア","shortName":"Snare E"},"41":{"name":"ローフロアタム","shortName":"Floor L"},"42":{"name":"クローズド・ハイハット","shortName":"HH Close"},"43":{"name":"ハイフロアタム","shortName":"Floor H"},"44":{"name":"ペダル・ハイハット","shortName":"HH Pedal"},"45":{"name":"ロータム","shortName":"Tom L"},"46":{"name":"オープン・ハイハット","shortName":"HH Open"},"47":{"name":"ローミッドタム","shortName":"Tom LM"},"48":{"name":"ハイミッドタム","shortName":"Tom HM"},"49":{"name":"クラッシュシンバル1","shortName":"Crash 1"},"50":{"name":"ハイタム","shortName":"Tom H"},"51":{"name":"ライドシンバル1","shortName":"Ride 1"},"52":{"name":"チャイニーズシンバル","shortName":"China"},"53":{"name":"ライドベル","shortName":"Ride Bell"},"54":{"name":"タンバリン","shortName":"Tamb"},"55":{"name":"スプラッシュシンバル","shortName":"Splash"},"56":{"name":"カウベル","shortName":"Cowbell"},"57":{"name":"クラッシュシンバル2","shortName":"Crash 2"},"58":{"name":"ビブラスラップ","shortName":"Vibra"},"59":{"name":"ライドシンバル2","shortName":"Ride 2"},"60":{"name":"ハイボンゴ","shortName":"Bongo H"},"61":{"name":"ローボンゴ","shortName":"Bongo L"},"62":{"name":"ミュート・ハイコンガ","shortName":"Conga M"},"63":{"name":"オープン・ハイコンガ","shortName":"Conga O"},"64":{"name":"ローコンガ","shortName":"Conga L"},"65":{"name":"ハイティンバレス","shortName":"Timb H"},"66":{"name":"ローティンバレス","shortName":"Timb L"},"67":{"name":"ハイアゴゴ","shortName":"Agogo H"},"68":{"name":"ローアゴゴ","shortName":"Agogo L"},"69":{"name":"カバサ","shortName":"Cabasa"},"70":{"name":"マラカス","shortName":"Maracas"},"71":{"name":"ショートホイッスル","shortName":"Whistle S"},"72":{"name":"ロングホイッスル","shortName":"Whistle L"},"73":{"name":"ショートギロ","shortName":"Guiro S"},"74":{"name":"ロングギロ","shortName":"Guiro L"},"75":{"name":"クラベス","shortName":"Claves"},"76":{"name":"ハイウッドブロック","shortName":"Wood H"},"77":{"name":"ローウッドブロック","shortName":"Wood L"},"78":{"name":"ミュート・クイーカ","shortName":"Cuica M"},"79":{"name":"オープン・クイーカ","shortName":"Cuica O"},"80":{"name":"ミュート・トライアングル","shortName":"Triangle M"},"81":{"name":"オープン・トライアングル","shortName":"Triangle O"}}, audio: {} };
let kitLoadPromise = null;
export const DRUM_KIT = kit;
export function loadDrumKit() {
  if (kitLoadPromise) return kitLoadPromise;
  kitLoadPromise = fetch(new URL('../data/gm1-drum-kit.json', import.meta.url))
    .then(response => { if (!response.ok) throw new Error(`GM drum kit JSON request failed (${response.status})`); return response.json(); })
    .then(data => {
      if (!data || !data.instruments || typeof data.instruments !== 'object') throw new Error('GM drum kit JSON has an invalid structure');
      Object.assign(kit, data, { instruments: { ...kit.instruments, ...data.instruments } });
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('qym:drum-kit-loaded'));
      return kit;
    })
    .catch(error => { console.warn('GM drum kit JSON could not be loaded; built-in synthesis defaults remain active.', error); return kit; });
  return kitLoadPromise;
}
void loadDrumKit();
let ac = null, compressor = null, reverbInput = null, convolver = null, reverbLevel = null, noiseBuffer = null;
let activeVoiceBus = null, activeVoiceTrim = 1;
let activeVoicePitchMultiplier = 1, activeVoiceDecayMultiplier = 1;
const safeNumber = (value, fallback, min = -Infinity, max = Infinity) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback;
};
const driveCurveCache = new Map();
function getShaper(amount){
  const key=Math.round(amount*10)/10;
  let curve=driveCurveCache.get(key);
  if(!curve){
    curve=new Float32Array(2048);const drive=Math.max(1,key),norm=Math.tanh(drive);
    for(let i=0;i<curve.length;i++){const x=i*2/(curve.length-1)-1;curve[i]=Math.tanh(x*drive)/norm;}
    driveCurveCache.set(key,curve);
  }
  // Each voice gets its own node; sharing a nonlinear node would sum unrelated voices before saturation.
  const sh=ac.createWaveShaper();sh.curve=curve;sh.oversample='4x';return sh;
}
function initDrumAudio(context, outputDestination = context.destination) {
  if (ac) return;
  ac = context;
  compressor = ac.createDynamicsCompressor();
  const compressorConfig = kit.audio?.compressor || {};
  compressor.threshold.value = safeNumber(compressorConfig.threshold, -17, -100, 0); compressor.knee.value = safeNumber(compressorConfig.knee, 12, 0, 40);
  compressor.ratio.value = safeNumber(compressorConfig.ratio, 2.7, 1, 20); compressor.attack.value = safeNumber(compressorConfig.attack, 0.007, 0.0001, 1); compressor.release.value = safeNumber(compressorConfig.release, 0.19, 0.001, 2);
  const master = ac.createGain(); master.gain.value = safeNumber(kit.audio?.masterGain, 0.78, 0, 2);
  compressor.connect(master); master.connect(outputDestination || ac.destination);
  const length = Math.floor(ac.sampleRate * safeNumber(kit.audio?.reverb?.lengthSeconds, 0.95, 0.1, 5));
  const impulse = ac.createBuffer(2,length,ac.sampleRate);
  for(let ch=0;ch<2;ch++){
    const data = impulse.getChannelData(ch); let z = 0;
    for(let i=0;i<length;i++){ const x = Math.random()*2-1; z = z*0.18 + x*0.82; const p = i/length; data[i] = z*Math.pow(1-p,3.0)*(ch ? 0.91 : 1); }
  }
  convolver = ac.createConvolver(); convolver.buffer = impulse;
  reverbInput = ac.createGain(); reverbInput.gain.value = 1;
  reverbLevel = ac.createGain(); reverbLevel.gain.value = safeNumber(kit.audio?.reverb?.level, 0.105, 0, 1);
  reverbInput.connect(convolver); convolver.connect(reverbLevel); reverbLevel.connect(compressor);
  noiseBuffer = ac.createBuffer(1,ac.sampleRate*2,ac.sampleRate);
  const nd = noiseBuffer.getChannelData(0); let pink = 0;
  for(let i=0;i<nd.length;i++){ const white = Math.random()*2-1; pink = pink*0.72 + white*0.28; nd[i] = white*0.72 + pink*0.28; }
}

function output(node, wet=0.045){
  // Every hit has its own trim bus. This keeps the relative balance between
  // instruments consistent without compressing the transients into one level.
  node.connect(activeVoiceBus || compressor);
  if(wet>0){const send=ac.createGain();send.gain.value=wet*activeVoiceTrim;node.connect(send);send.connect(reverbInput);}
}
function envelope(g,t,dur,peak,attack=0.001){
  const a=Math.max(0.0002,Math.min(attack,dur*0.35));
  g.gain.setValueAtTime(0.0001,t);
  g.gain.linearRampToValueAtTime(Math.max(0.0001,peak),t+a);
  g.gain.exponentialRampToValueAtTime(0.0001,t+dur);
}
function tone(freq,t,dur,opt={}){
  freq *= activeVoicePitchMultiplier;
  dur *= activeVoiceDecayMultiplier;
  const scaledPitchCurve = opt.pitchCurve?.map(point => [point[0], point[1] * activeVoicePitchMultiplier]);
  const o=ac.createOscillator(), g=ac.createGain();
  o.type=opt.type||'sine';
  if(scaledPitchCurve && scaledPitchCurve.length){
    const points=scaledPitchCurve;
    o.frequency.setValueAtTime(Math.max(1,points[0][1]),t+Math.max(0,points[0][0]));
    for(let i=1;i<points.length;i++){
      const when=t+Math.min(dur,Math.max(points[i-1][0]+0.0001,points[i][0]));
      o.frequency.exponentialRampToValueAtTime(Math.max(1,points[i][1]),when);
    }
  }else{
    o.frequency.setValueAtTime(freq,t);
    if(opt.endFreq!==undefined && opt.endFreq>0){
      o.frequency.exponentialRampToValueAtTime(opt.endFreq * activeVoicePitchMultiplier,t+dur);
    }
  }
  if(opt.detune) o.detune.setValueAtTime(opt.detune,t);
  if(opt.vibrato){
    const lfo=ac.createOscillator(), depth=ac.createGain();
    lfo.frequency.value=opt.vibrato.rate||5.2; depth.gain.value=opt.vibrato.depth||7;
    lfo.connect(depth);depth.connect(o.detune);lfo.start(t);lfo.stop(t+dur);
  }
  let source=o;
  if(opt.filter){
    const f=ac.createBiquadFilter();f.type=opt.filter.type||'lowpass';
    f.frequency.setValueAtTime(opt.filter.freq||4000,t);f.Q.value=opt.filter.q||0.7;
    o.connect(f);source=f;
  }
  if(opt.drive){const sh=getShaper(opt.drive);source.connect(sh);source=sh;}
  if(opt.pan!==undefined){const p=ac.createStereoPanner();p.pan.setValueAtTime(opt.pan,t);source.connect(p);source=p;}
  envelope(g,t,dur,opt.gain===undefined?0.2:opt.gain,opt.attack||0.0015);
  source.connect(g);output(g,opt.wet===undefined?0.045:opt.wet);
  o.start(t);o.stop(t+dur+0.025);
}
function noise(t,dur,opt={}){
  dur *= activeVoiceDecayMultiplier;
  const s=ac.createBufferSource(),g=ac.createGain();
  s.buffer=noiseBuffer;s.loop=true;s.playbackRate.value=opt.rate||1;
  let node=s;
  if(opt.hp){const f=ac.createBiquadFilter();f.type='highpass';f.frequency.setValueAtTime(opt.hp,t);f.Q.value=opt.q||0.7;node.connect(f);node=f;}
  if(opt.lp){const f=ac.createBiquadFilter();f.type='lowpass';f.frequency.setValueAtTime(opt.lp,t);f.Q.value=opt.q||0.7;node.connect(f);node=f;}
  if(opt.bp){const f=ac.createBiquadFilter();f.type='bandpass';f.frequency.setValueAtTime(opt.bp,t);f.Q.value=opt.q||1.0;node.connect(f);node=f;}
  if(opt.sweep){
    const f=ac.createBiquadFilter();f.type='bandpass';f.frequency.setValueAtTime(opt.sweep[0],t);
    f.frequency.exponentialRampToValueAtTime(opt.sweep[1],t+dur);f.Q.value=opt.q||2.0;node.connect(f);node=f;
  }
  if(opt.drive){const sh=getShaper(opt.drive);node.connect(sh);node=sh;}
  if(opt.pan!==undefined){const p=ac.createStereoPanner();p.pan.setValueAtTime(opt.pan,t);node.connect(p);node=p;}
  envelope(g,t,dur,opt.gain===undefined?0.15:opt.gain,opt.attack||0.001);
  node.connect(g);output(g,opt.wet===undefined?0.025:opt.wet);
  s.start(t,Math.random()*1.7);s.stop(t+dur+0.025);
}
function metal(t,parts,dur,level=0.18,wet=0.12){
  for(const p of parts){
    const [f,a,d,det=0] = p;
    tone(f,t,Math.min(d,dur),{gain:level*a,attack:0.0008,detune:(Math.random()*2-1)*det,wet});
  }
}
function burstTrain(t,count,spacing,make){for(let i=0;i<count;i++)make(t+i*spacing,i);}

// Tuned membrane: several slightly inharmonic modes, a fast initial pitch settle,
// and a short broadband beater/skin transient. Intended for full-size drum shells.
function membrane(t,fundamental,dur,opt={}){
  const ratios=opt.ratios||[1,1.59,2.14,2.30,2.65];
  const levels=opt.levels||[1,0.29,0.15,0.075,0.045];
  const tails=opt.tails||[1,0.70,0.48,0.35,0.25];
  const drop=opt.drop||0.045;
  for(let i=0;i<ratios.length;i++){
    const f=fundamental*ratios[i], d=dur*tails[i];
    const start=f*(opt.initialLift||1.105);
    tone(f,t,d,{
      pitchCurve:[[0,start],[drop,f*0.985],[d,f]],
      gain:(opt.gain||0.7)*levels[i],attack:0.00045,drive:opt.drive||1.12,
      filter:{type:'lowpass',freq:opt.cutoff||4200},wet:opt.wet===undefined?0.012:opt.wet
    });
  }
  noise(t,opt.attackDur||0.018,{bp:opt.noiseFreq||Math.max(650,fundamental*7),q:0.72,
    gain:opt.noiseGain===undefined?0.11:opt.noiseGain,attack:0.00015,wet:0});
}

// Inharmonic, independently decaying resonances give bells and triangles a solid
// metallic body without the thin square-wave character of simple synth beeps.
function metalResonator(t,base,modes,dur,level=0.2,wet=0.025,strike=0.045){
  for(const [ratio,weight,decay] of modes){
    const f=base*ratio, d=Math.min(dur,dur*decay);
    tone(f,t,d,{type:'sine',gain:level*weight,attack:0.00012,drive:1.02,
      filter:{type:'lowpass',freq:Math.min(11500,f*2.8)},wet});
  }
  noise(t,0.006,{hp:1500,lp:9000,gain:strike,attack:0.0001,wet:0});
}



// Excite a band-limited material resonance with a very short noise impulse.
// Unlike a naked oscillator, each mode starts with a broadband strike and rings
// according to its own centre frequency, bandwidth and decay time.
function excitedMode(t,freq,decay,level,opt={}){
  // A short strike excites a resonant mode; the mode then rings independently.
  // The previous noise-through-bandpass implementation stopped ringing almost
  // as soon as its few-millisecond noise burst ended, regardless of `decay`.
  const osc=ac.createOscillator(),amp=ac.createGain();
  osc.type=opt.wave||'sine';
  osc.frequency.setValueAtTime(Math.max(20,freq),t);
  if(opt.detune)osc.detune.setValueAtTime((Math.random()*2-1)*opt.detune,t);
  const attack=opt.attack||0.0007;
  amp.gain.setValueAtTime(0.0001,t);
  amp.gain.linearRampToValueAtTime(Math.max(0.0001,level),t+attack);
  amp.gain.exponentialRampToValueAtTime(0.0001,t+Math.max(0.025,decay));
  let node=osc;
  if(opt.lowpass){const f=ac.createBiquadFilter();f.type='lowpass';f.frequency.setValueAtTime(opt.lowpass,t);f.Q.value=0.65;osc.connect(f);node=f;}
  node.connect(amp);output(amp,opt.wet===undefined?0.008:opt.wet);
  osc.start(t);osc.stop(t+Math.max(0.025,decay)+0.03);
}

// A hand-played membrane: several slightly inharmonic head modes, a modest
// downward pitch settle, skin slap and low shell reflections. The tuned modes
// are only part of the sound; the strike noise supplies the physical attack.
function handDrum(t,cfg){
  const ratios=cfg.ratios||[1,1.53,2.13,2.72,3.38];
  const levels=cfg.levels||[1,0.34,0.17,0.085,0.038];
  const tails=cfg.tails||[1,0.68,0.47,0.31,0.20];
  for(let i=0;i<ratios.length;i++){
    const f=cfg.base*ratios[i],d=cfg.decay*tails[i];
    const settle=cfg.settle||0.026;
    tone(f,t,d,{type:'sine',pitchCurve:[[0,f*(1+(cfg.lift||0.045))],[settle,f*(1-(cfg.drop||0.018))],[d,f*0.992]],
      gain:cfg.gain*levels[i],attack:0.00065,filter:{type:'lowpass',freq:cfg.cutoff||6200},wet:cfg.wet||0.012});
  }
  // The head tone is supported by separate finger-slap, skin friction and
  // hollow-shell components so each drum is not merely a transposed pitch.
  noise(t,cfg.attackDur||0.014,{bp:cfg.attackBp||1900,q:cfg.attackQ||0.72,gain:cfg.attackGain||0.14,attack:0.00012,wet:0});
  noise(t,cfg.skinDur||0.045,{hp:cfg.skinHp||450,lp:cfg.skinLp||8200,gain:cfg.skinGain||0.085,attack:0.0003,wet:cfg.wet||0.012});
  if(cfg.slap){const x=cfg.slap;noise(t,x.dur,{bp:x.bp,q:x.q||0.8,gain:x.gain,attack:x.attack||0.0001,wet:x.wet||0});}
  if(cfg.body){const x=cfg.body;noise(t,x.dur,{bp:x.bp,q:x.q||0.8,gain:x.gain,attack:x.attack||0.0005,wet:cfg.wet||0.012});}
  if(cfg.friction){const x=cfg.friction;noise(t,x.dur,{sweep:x.sweep,q:x.q||1.2,gain:x.gain,attack:x.attack||0.001,wet:x.wet||0});}
  if(cfg.shell){
    for(const [f,a,d,q] of cfg.shell)excitedMode(t,f,d,a,{q,detune:1.2,wet:cfg.wet||0.012});
  }
}

function woodBlock(t,modes,attackBand,tail=0.32){
  noise(t,0.0048,{hp:1550,lp:11200,gain:0.145,attack:0.00008,wet:0});
  noise(t,0.045,{bp:attackBand,q:0.62,gain:0.095,attack:0.00012,wet:0.006});
  noise(t,0.085,{lp:1050,gain:0.040,attack:0.0003,wet:0.008});
  for(const [f,a,d,q] of modes)excitedMode(t,f,Math.min(d,tail),a,{q,detune:0.8,wet:0.012});
}

function triangleHit(t,muted){
  const modes=muted?[
    [2460,0.092,0.31,10],[3710,0.077,0.275,12],[4930,0.061,0.235,14],
    [6280,0.047,0.205,16],[7740,0.031,0.17,18],[9280,0.020,0.135,19]
  ]:[
    [2460,0.096,2.15,16],[3710,0.088,1.92,18],[4930,0.075,1.68,19],
    [6280,0.062,1.43,20],[7740,0.050,1.20,21],[9280,0.037,0.98,22],
    [10850,0.025,0.77,22]
  ];
  noise(t,0.012,{hp:2350,lp:14800,gain:muted?0.125:0.14,attack:0.0001,wet:0});
  noise(t,0.036,{bp:4900,q:0.72,gain:0.039,attack:0.0001,wet:0.006});
  for(const [f,a,d,q] of modes)excitedMode(t,f,d,a,{detune:0.45,wet:muted?0.012:0.024});
}


const voiceTrim = {
  35:0.58,36:0.56,37:0.88,38:0.68,39:0.66,40:0.68,41:0.67,42:0.93,
  43:0.67,44:0.88,45:0.68,46:0.78,47:0.68,48:0.67,49:0.66,50:0.66,
  51:0.88,52:0.62,53:0.88,54:0.76,55:0.76,56:0.68,57:0.64,58:0.70,
  59:0.88,60:0.73,61:0.70,62:0.76,63:0.69,64:0.64,65:0.68,66:0.66,
  67:0.70,68:0.68,69:0.78,70:0.78,71:0.82,72:0.80,73:0.78,74:0.76,
  75:0.86,76:0.79,77:0.75,78:0.78,79:0.73,80:0.86,81:0.76
};

// Every MIDI key has its own spectral recipe and transient structure. Large kit drums use fuller low-mid bodies; cymbals use controlled filtered-noise washes instead of dense high-pitched mode stacks.
// Independent procedural synthesis for all GM1 percussion keys.
const hit = {
35(t){ // Acoustic bass drum: high beater pitch collapses rapidly into a short sub tail
  tone(165,t,0.34,{pitchCurve:[[0,178],[0.032,43],[0.34,36]],gain:1.02,attack:0.0006,
    drive:2.2,filter:{type:'lowpass',freq:250},wet:0.006});
  tone(86,t,0.105,{pitchCurve:[[0,112],[0.024,57],[0.105,48]],gain:0.16,attack:0.0002,
    drive:1.4,filter:{type:'lowpass',freq:420},wet:0});
  noise(t,0.009,{bp:1850,q:0.7,gain:0.055,attack:0.0001,wet:0});
},36(t){ // Bass drum 1: harder transient, fast downward sweep, controlled low-end sustain
  tone(190,t,0.30,{pitchCurve:[[0,205],[0.027,51],[0.30,43]],gain:1.04,attack:0.00045,
    drive:2.8,filter:{type:'lowpass',freq:290},wet:0.005});
  tone(58,t+0.004,0.23,{pitchCurve:[[0,62],[0.035,47],[0.23,42]],gain:0.25,attack:0.0005,
    drive:1.3,filter:{type:'lowpass',freq:155},wet:0.003});
  noise(t,0.007,{bp:2200,q:0.72,gain:0.07,attack:0.0001,wet:0});
},37(t){ // Side stick: sharp rim crack with a small wooden shell resonance
  noise(t,0.0045,{hp:2100,lp:11800,gain:0.22,attack:0.00007,wet:0});
  noise(t,0.075,{bp:1120,q:0.68,gain:0.105,attack:0.0001,wet:0.006});
  noise(t,0.028,{bp:3150,q:0.9,gain:0.052,attack:0.00008,wet:0});
  excitedMode(t,635,0.145,0.061,{q:3.8,wet:0.006});
  excitedMode(t,1280,0.118,0.067,{q:5.2,wet:0.006});
  excitedMode(t,2260,0.082,0.043,{q:6.8,wet:0.003});
},
38(t){ // Acoustic snare: broad snare-wire wash over a full, damped shell
  membrane(t,174,0.31,{gain:0.50,levels:[1,0.24,0.11,0.055,0.025],tails:[1,0.62,0.40,0.29,0.20],
    drop:0.035,noiseFreq:1250,noiseGain:0.16,attackDur:0.014,cutoff:3900,wet:0.012});
  noise(t,0.235,{hp:420,lp:9300,gain:0.43,attack:0.00045,drive:1.15,wet:0.012});
  noise(t,0.028,{bp:2850,q:0.72,gain:0.12,attack:0.0001,wet:0});
},39(t){ // Hand clap: layered EDM clap with close transient and short stereo-spread reflections
  noise(t,0.014,{bp:1650,q:0.8,gain:0.43,attack:0.0001,drive:2,pan:-0.22,wet:0});
  noise(t+0.012,0.019,{bp:2100,q:0.8,gain:0.36,attack:0.0001,drive:2,pan:0.2,wet:0});
  noise(t+0.027,0.028,{bp:2750,q:0.72,gain:0.29,attack:0.0001,drive:2,pan:-0.12,wet:0.01});
  noise(t+0.046,0.105,{hp:900,lp:7200,gain:0.19,attack:0.0005,drive:1.5,wet:0.07});
  tone(260,t,0.12,{endFreq:175,gain:0.12,attack:0.0007,drive:3,filter:{type:'lowpass',freq:900},wet:0.025});
},
40(t){ // Electric snare: deeper, heavier body with a firm broadband electronic snap
  membrane(t,192,0.255,{gain:0.46,levels:[1,0.28,0.12,0.055,0.025],tails:[1,0.58,0.38,0.25,0.18],
    drop:0.027,noiseFreq:1750,noiseGain:0.12,attackDur:0.011,cutoff:4700,drive:1.35,wet:0.008});
  noise(t,0.16,{hp:950,lp:10500,gain:0.34,attack:0.0002,drive:1.5,wet:0.012});
  noise(t,0.016,{bp:3500,q:0.8,gain:0.12,attack:0.0001,wet:0});
},41(t){ // Low floor tom: large shell, low fundamental, non-harmonic membrane modes
  membrane(t,76,0.66,{gain:0.82,drop:0.052,noiseFreq:720,noiseGain:0.16,attackDur:0.022,cutoff:3600,wet:0.012});
},42(t){ // Closed hi-hat: slightly longer, dry high-frequency noise with a soft closure tail
  noise(t,0.052,{hp:5600,lp:13200,gain:0.17,attack:0.00012,wet:0});
  noise(t,0.038,{bp:7900,q:0.62,gain:0.045,attack:0.0001,wet:0});
},43(t){ // High floor tom: substantial shell tone, pitched lower than the previous toy-like version
  membrane(t,98,0.59,{gain:0.78,drop:0.046,noiseFreq:900,noiseGain:0.145,attackDur:0.019,cutoff:4100,wet:0.012});
},44(t){ // Pedal hi-hat: compact low-passed noise scrape only
  noise(t,0.062,{hp:1050,lp:7600,gain:0.18,attack:0.00025,wet:0});
},45(t){ // Low tom: rounded, weighty membrane resonance with a short pitch settle
  membrane(t,119,0.53,{gain:0.76,drop:0.041,noiseFreq:1050,noiseGain:0.13,attackDur:0.017,cutoff:4500,wet:0.01});
},46(t){ // Open hi-hat: sustained airy noise only, without a metallic ringing layer
  noise(t,0.54,{hp:4800,lp:12200,gain:0.205,attack:0.002,wet:0.012});
  noise(t,0.33,{hp:1900,lp:6900,gain:0.07,attack:0.003,wet:0.008});
},47(t){ // Low-mid tom: broad shell modes and a firm low-mid attack
  membrane(t,143,0.48,{gain:0.72,drop:0.037,noiseFreq:1280,noiseGain:0.12,attackDur:0.015,cutoff:4900,wet:0.01});
},48(t){ // High-mid tom: full-bodied rather than a thin pitched ping
  membrane(t,166,0.43,{gain:0.70,drop:0.033,noiseFreq:1500,noiseGain:0.115,attackDur:0.014,cutoff:5200,wet:0.01});
},49(t){ // Crash 1: broad bright noise wash only; no metallic oscillators
  noise(t,1.03,{hp:1450,lp:12500,gain:0.30,attack:0.001,wet:0.028});
  noise(t,0.66,{hp:900,lp:5900,gain:0.082,attack:0.0015,wet:0.022});
  noise(t,0.025,{hp:2100,lp:9200,gain:0.09,attack:0.00015,wet:0});
},50(t){ // High tom: focused high-shell resonance with a solid fundamental
  membrane(t,194,0.37,{gain:0.66,drop:0.030,noiseFreq:1760,noiseGain:0.105,attackDur:0.012,cutoff:5600,wet:0.008});
},51(t){ // Ride 1: steady, fine-grained noise tick only; no bell-like partials
  noise(t,0.25,{hp:3600,lp:11600,gain:0.13,attack:0.0005,wet:0.008});
  noise(t,0.075,{hp:1500,lp:6100,gain:0.035,attack:0.0003,wet:0});
},52(t){ // China: trashy, explosive, uneven noise wash with a dark low-mid body
  noise(t,0.030,{hp:1750,lp:14500,gain:0.145,attack:0.00008,wet:0});
  noise(t,1.12,{hp:620,lp:12800,gain:0.235,attack:0.00065,wet:0.034});
  noise(t,0.91,{sweep:[5200,1650],q:0.62,gain:0.125,attack:0.001,wet:0.026});
  noise(t+0.006,0.78,{sweep:[2750,760],q:0.74,gain:0.078,attack:0.0015,wet:0.022});
  noise(t,0.62,{hp:440,lp:3600,gain:0.075,attack:0.002,wet:0.024});
},53(t){ // Ride bell area: dry, bright noise tick only, without a metallic ringing tone
  noise(t,0.19,{hp:2500,lp:11200,gain:0.16,attack:0.00025,wet:0.006});
  noise(t,0.075,{hp:950,lp:4900,gain:0.045,attack:0.0002,wet:0});
},54(t){ // Tambourine: jingle texture from staggered high-frequency noise grains
  burstTrain(t,10,0.011,(tt,i)=>noise(tt,0.025+(i%3)*0.007,{hp:3600+(i%4)*420,lp:11600,q:0.72,
    gain:0.13*(1-i/16),attack:0.00012,pan:(i%2?0.18:-0.18),wet:0.01}));
  noise(t+0.028,0.13,{hp:5100,lp:12000,gain:0.055,attack:0.001,wet:0.008});
},55(t){ // Splash: short, bright noise-only burst with a fast decay
  noise(t,0.27,{hp:1900,lp:12800,gain:0.28,attack:0.0006,wet:0.018});
  noise(t,0.15,{hp:900,lp:6100,gain:0.065,attack:0.0008,wet:0.012});
},56(t){ // Cowbell: hollow steel body with a non-harmonic, inharmonic mode spectrum
  metalResonator(t,505,[[1,0.76,1],[1.48,1,0.82],[2.13,0.38,0.67],[2.61,0.25,0.52],[3.34,0.14,0.34],[4.08,0.07,0.23]],0.31,0.245,0.025,0.055);
},57(t){ // Crash 2: lower, heavier noise-only crash, darker than Crash 1
  noise(t,1.12,{hp:650,lp:9800,gain:0.285,attack:0.0012,wet:0.032});
  noise(t,0.74,{hp:230,lp:3600,gain:0.12,attack:0.0015,wet:0.026});
  noise(t,0.022,{hp:950,lp:6900,gain:0.08,attack:0.00015,wet:0});
},58(t){ // Vibraslap: wooden impact followed by a loose spring-and-teeth rattle
  noise(t,0.006,{hp:950,lp:8200,gain:0.235,attack:0.00008,wet:0});
  noise(t,0.047,{bp:520,q:0.72,gain:0.125,attack:0.00012,wet:0.014});
  noise(t,0.36,{sweep:[2400,1050],q:0.72,gain:0.052,attack:0.001,wet:0.025});
  excitedMode(t,238,0.30,0.034,{wet:0.018});
  excitedMode(t,715,0.34,0.026,{wet:0.014});
  let at=0.014;
  for(let i=0;i<43;i++){
    at+=0.0045+Math.random()*0.018;
    const fade=Math.exp(-at*2.45);
    const f=620+Math.random()*3650;
    noise(t+at,0.0045+Math.random()*0.012,{bp:f,q:0.72+Math.random()*1.5,
      gain:0.13*fade,attack:0.00008,pan:(Math.random()-0.5)*0.42,wet:0.012+Math.random()*0.012});
  }
  for(let i=0;i<8;i++){
    const tt=t+0.11+i*0.047+Math.random()*0.018;
    noise(tt,0.012+Math.random()*0.014,{hp:1450+Math.random()*1700,lp:9000,
      gain:0.043*Math.exp(-i*0.24),attack:0.0001,pan:(Math.random()-0.5)*0.3,wet:0.014});
  }
},
59(t){ // Ride 2: darker, lower noise tick only, with no pitched bell layer
  noise(t,0.23,{hp:2450,lp:9000,gain:0.145,attack:0.0006,wet:0.008});
  noise(t,0.065,{hp:850,lp:4300,gain:0.045,attack:0.0003,wet:0});
},60(t){ // High bongo: small taut head, sharp finger slap and bright shell chatter
  handDrum(t,{base:426,decay:0.39,gain:0.40,lift:0.068,drop:0.036,settle:0.018,
    ratios:[1,1.61,2.27,2.91,3.58,4.22],levels:[1,0.31,0.22,0.105,0.052,0.025],tails:[0.82,0.69,0.51,0.37,0.25,0.16],
    attackBp:2580,attackQ:0.65,attackGain:0.19,skinHp:1050,skinLp:10500,skinGain:0.13,skinDur:0.070,wet:0.014,
    slap:{bp:3450,dur:0.025,gain:0.115,q:0.72},body:{bp:780,dur:0.095,gain:0.055,q:0.55},
    shell:[[820,0.052,0.17,4.2],[1780,0.031,0.12,6.0]]});
},
61(t){ // Low bongo: broader palm contact, lower woody cavity and a rounder skin bloom
  handDrum(t,{base:224,decay:0.58,gain:0.48,lift:0.052,drop:0.028,settle:0.036,
    ratios:[1,1.43,2.02,2.58,3.18,3.76],levels:[1,0.40,0.20,0.105,0.052,0.025],tails:[1,0.81,0.62,0.43,0.29,0.19],
    attackBp:1180,attackGain:0.13,skinHp:260,skinLp:6900,skinGain:0.125,skinDur:0.092,wet:0.024,
    slap:{bp:1650,dur:0.043,gain:0.085,q:0.62},body:{bp:430,dur:0.16,gain:0.085,q:0.55},
    shell:[[310,0.075,0.27,3.4],[690,0.052,0.22,4.8]]});
},
62(t){ // Muted high conga: palm-deadened slap with strong broadband skin contact
  handDrum(t,{base:292,decay:0.22,gain:0.27,lift:0.085,drop:0.078,settle:0.012,
    ratios:[1,1.72,2.46,3.25],levels:[1,0.18,0.065,0.022],tails:[0.62,0.40,0.24,0.13],
    attackBp:3150,attackQ:0.68,attackGain:0.255,attackDur:0.012,skinHp:1050,skinLp:9200,skinGain:0.235,skinDur:0.075,wet:0.004,
    slap:{bp:4200,dur:0.022,gain:0.15,q:0.62},body:{bp:950,dur:0.065,gain:0.06,q:0.6},
    shell:[[1120,0.018,0.085,4.2],[2180,0.013,0.060,6.0]]});
},
63(t){ // Open high conga: resonant open-hand slap, nasal skin modes and a hollow shell bloom
  handDrum(t,{base:354,decay:0.69,gain:0.43,lift:0.052,drop:0.024,settle:0.041,
    ratios:[1,1.48,2.09,2.73,3.46,4.12],levels:[1,0.39,0.21,0.11,0.052,0.026],tails:[1,0.84,0.64,0.46,0.31,0.20],
    attackBp:1880,attackGain:0.16,skinHp:520,skinLp:8500,skinGain:0.115,skinDur:0.092,wet:0.029,
    slap:{bp:2380,dur:0.034,gain:0.09,q:0.68},body:{bp:610,dur:0.19,gain:0.075,q:0.55},
    friction:{sweep:[1750,820],dur:0.11,gain:0.034,q:0.9},
    shell:[[225,0.068,0.31,3.3],[680,0.053,0.29,5.0],[1320,0.032,0.21,6.7]]});
},
64(t){ // Low conga: deep open bass stroke, soft palm slap and a large hollow shell
  handDrum(t,{base:166,decay:0.82,gain:0.52,lift:0.055,drop:0.031,settle:0.048,
    ratios:[1,1.45,2.06,2.61,3.24,3.88],levels:[1,0.43,0.23,0.12,0.058,0.028],tails:[1,0.85,0.66,0.48,0.33,0.22],
    attackBp:760,attackGain:0.14,skinHp:190,skinLp:6200,skinGain:0.16,skinDur:0.115,wet:0.036,
    slap:{bp:1020,dur:0.055,gain:0.075,q:0.58},body:{bp:245,dur:0.24,gain:0.095,q:0.48},
    shell:[[98,0.082,0.42,3.0],[198,0.067,0.37,3.9],[405,0.039,0.28,5.2]]});
},
65(t){ // High timbales: bright stick-on-head attack, sharp steel rim and ringing shell
  handDrum(t,{base:508,decay:0.47,gain:0.31,lift:0.035,drop:0.016,settle:0.020,
    ratios:[1,1.58,2.36,3.13,3.96,4.72],levels:[1,0.34,0.19,0.105,0.052,0.025],tails:[0.88,0.72,0.54,0.38,0.26,0.17],
    attackBp:3650,attackGain:0.205,attackDur:0.010,skinHp:1300,skinLp:11800,skinGain:0.085,skinDur:0.052,wet:0.018,
    slap:{bp:5100,dur:0.016,gain:0.11,q:0.7},body:{bp:2450,dur:0.12,gain:0.045,q:0.65},
    shell:[[1320,0.105,0.48,7.5],[2180,0.092,0.42,9.5],[3480,0.071,0.34,12],[5120,0.045,0.26,14]]});
  excitedMode(t,6940,0.21,0.026,{wet:0.012});
},
66(t){ // Low timbales: deeper head note with a broad, hollow steel-shell ring
  handDrum(t,{base:286,decay:0.67,gain:0.39,lift:0.038,drop:0.019,settle:0.030,
    ratios:[1,1.55,2.29,3.02,3.82,4.55],levels:[1,0.37,0.20,0.11,0.055,0.027],tails:[1,0.82,0.63,0.45,0.31,0.20],
    attackBp:2350,attackGain:0.17,attackDur:0.012,skinHp:430,skinLp:9400,skinGain:0.12,skinDur:0.075,wet:0.028,
    slap:{bp:2850,dur:0.026,gain:0.075,q:0.65},body:{bp:940,dur:0.17,gain:0.060,q:0.55},
    shell:[[720,0.105,0.58,5.8],[1420,0.095,0.53,8],[2360,0.076,0.43,10.5],[3590,0.052,0.34,12.5]]});
  excitedMode(t,5210,0.27,0.031,{wet:0.014});
},
67(t){ // High agogo: compact steel bell with a clear but inharmonic metallic spectrum
  metalResonator(t,790,[[1,0.82,1],[1.47,0.72,0.85],[2.06,0.30,0.68],[2.58,0.19,0.49],[3.28,0.10,0.34],[4.12,0.045,0.22]],0.39,0.205,0.03,0.045);
},68(t){ // Low agogo: deeper steel bell with a longer, heavier resonance
  metalResonator(t,535,[[1,0.85,1],[1.43,0.76,0.90],[1.98,0.34,0.73],[2.51,0.21,0.57],[3.19,0.12,0.40],[3.96,0.055,0.27]],0.47,0.22,0.032,0.05);
},69(t){ // Cabasa: short granular metallic scrape, softened into an EDM shaker texture
  burstTrain(t,15,0.007,(tt,i)=>noise(tt,0.017+(i%3)*0.004,{bp:3600+(i%5)*420,q:1.15,gain:0.085*(1-i/22),attack:0.00012,drive:1.5,pan:(i%2?0.18:-0.18),wet:0.008}));
},
70(t){ // Maracas: dry, bright, tightly gated shaker grains
  for(let i=0;i<28;i++){
    const tt=t+i*0.0055+Math.random()*0.002;
    noise(tt,0.006+(i%3)*0.002,{hp:4900+(i%5)*360,lp:10800,gain:0.09*(1-i/36)*(0.8+Math.random()*0.4),attack:0.0001,drive:1.4,wet:0});
  }
},
71(t){ // Short whistle: breathy onset, a small lip-bend and a soft airy cutoff
  noise(t,0.205,{bp:2380,q:0.88,gain:0.045,attack:0.018,wet:0.008});
  noise(t,0.18,{hp:5100,lp:11200,gain:0.022,attack:0.022,wet:0});
  tone(2280,t,0.225,{pitchCurve:[[0,2110],[0.035,2460],[0.105,2375],[0.225,2260]],gain:0.118,attack:0.021,
    vibrato:{rate:5.1,depth:3.6},filter:{type:'lowpass',freq:5800},wet:0.012});
  tone(4560,t+0.012,0.18,{pitchCurve:[[0,4220],[0.05,4850],[0.18,4480]],gain:0.012,attack:0.025,
    vibrato:{rate:5.1,depth:4.2},filter:{type:'lowpass',freq:7600},wet:0.005});
},
72(t){ // Long whistle: steady air column with breath flutter, slight pitch drift and a natural fade
  noise(t,1.08,{bp:2050,q:0.76,gain:0.038,attack:0.060,wet:0.018});
  noise(t,0.97,{hp:3900,lp:10300,gain:0.020,attack:0.075,wet:0.008});
  tone(1760,t,1.12,{pitchCurve:[[0,1660],[0.09,1825],[0.36,1790],[0.78,1810],[1.12,1725]],gain:0.145,attack:0.055,
    vibrato:{rate:4.35,depth:3.0},filter:{type:'lowpass',freq:4900},wet:0.023});
  tone(3515,t+0.014,1.00,{pitchCurve:[[0,3330],[0.12,3650],[0.52,3580],[1.00,3430]],gain:0.018,attack:0.065,
    vibrato:{rate:4.35,depth:3.6},filter:{type:'lowpass',freq:7100},wet:0.012});
  noise(t+0.10,0.76,{sweep:[2800,1900],q:0.65,gain:0.012,attack:0.08,wet:0.008});
},
73(t){ // Short guiro: fast rising digital scrape with a compact decay
  burstTrain(t,5,0.016,(tt,i)=>noise(tt,0.022,{sweep:[1050+i*100,3300+i*130],q:2.5,gain:0.17-i*0.018,attack:0.0002,drive:2,wet:0}));
  tone(370,t,0.075,{endFreq:250,gain:0.06,attack:0.0004,drive:2,filter:{type:'lowpass',freq:1300},wet:0.006});
},
74(t){ // Long guiro: stepped formant sweep, designed as a rhythmic electronic rasp
  for(let i=0;i<18;i++){
    const p=i/17, f=1050+Math.sin(p*Math.PI*2.1)*850+p*450;
    noise(t+i*0.016,0.028,{bp:f,q:2.7,gain:0.12*(0.9+0.1*Math.sin(p*Math.PI)),attack:0.0002,drive:1.8,pan:(i%2?0.12:-0.12),wet:0.008});
  }
  noise(t+0.015,0.34,{hp:1250,lp:6800,gain:0.04,attack:0.002,wet:0.012});
},
75(t){ // Claves: hard, dry digital wood click with a short resonant snap
  tone(1980,t,0.085,{type:'triangle',gain:0.31,attack:0.0001,drive:4,filter:{type:'lowpass',freq:4800},wet:0.012});
  tone(2970,t,0.048,{gain:0.13,attack:0.0001,drive:3,filter:{type:'lowpass',freq:5600},wet:0.006});
  noise(t,0.0035,{bp:3400,q:1,gain:0.07,attack:0.0001,wet:0});
},
76(t){ // High woodblock: compact hardwood block with a crisp attack and short woody cavity ring
  woodBlock(t,[[930,0.145,0.34,3.8],[1510,0.112,0.29,4.8],[2380,0.070,0.22,5.8],[3420,0.034,0.16,7.0]],1420,0.36);
},
77(t){ // Low woodblock: larger hollow block, deeper body and longer resonant cavity
  woodBlock(t,[[455,0.185,0.48,3.1],[810,0.142,0.42,4.0],[1430,0.092,0.33,5.0],[2260,0.048,0.24,6.2]],770,0.50);
},
78(t){ // Muted cuica: hand-damped membrane thud with a short, grainy friction squeak
  noise(t,0.075,{lp:760,gain:0.095,attack:0.001,wet:0.008});
  noise(t,0.15,{sweep:[620,1450],q:0.88,gain:0.115,attack:0.012,wet:0.008});
  noise(t,0.14,{sweep:[1350,2450],q:1.65,gain:0.072,attack:0.016,wet:0.006});
  noise(t+0.018,0.105,{sweep:[2200,820],q:1.25,gain:0.063,attack:0.008,wet:0.006});
  noise(t+0.025,0.085,{bp:510,q:0.62,gain:0.052,attack:0.003,wet:0.01});
  for(let i=0;i<5;i++)noise(t+0.018+i*0.021,0.018,{bp:950+i*310,q:0.78,gain:0.025,attack:0.001,wet:0});
},
79(t){ // Open cuica: sustained two-part rubbing stroke with resonant drum skin and airy friction
  noise(t,0.61,{lp:1050,gain:0.085,attack:0.025,wet:0.022});
  noise(t,0.56,{sweep:[360,1510],q:0.82,gain:0.165,attack:0.024,wet:0.020});
  noise(t,0.50,{sweep:[900,2860],q:1.75,gain:0.088,attack:0.035,wet:0.014});
  noise(t+0.20,0.38,{sweep:[2300,760],q:1.45,gain:0.082,attack:0.014,wet:0.016});
  noise(t+0.08,0.46,{hp:360,lp:2300,gain:0.069,attack:0.025,wet:0.022});
  noise(t+0.11,0.36,{bp:530,q:0.52,gain:0.048,attack:0.02,wet:0.016});
  for(let i=0;i<9;i++)noise(t+0.05+i*0.052,0.024,{bp:730+i*185,q:0.76,gain:0.022,attack:0.001,wet:0.004});
},
80(t){ // Muted triangle: real metallic strike spectrum, quickly damped by hand contact
  triangleHit(t,true);
},81(t){ // Open triangle: bright, inharmonic steel modes with a long natural metallic decay
  triangleHit(t,false);
}

};

export function initDrumSynth(context, outputDestination = context?.destination) { initDrumAudio(context, outputDestination); }
export function playDrumNote(note, velocity = 100, trackVolume = 1, scheduledTime = null) {
  const midiNote = Math.round(Number(note));
  if (!ac || midiNote < 35 || midiNote > 81 || !hit[midiNote]) return null;
  const config = kit.instruments?.[String(midiNote)] || {};
  const trim = safeNumber(config.voiceTrim, voiceTrim[midiNote] ?? 0.75, 0, 2);
  const velocityGain = Math.max(1, Math.min(127, Number(velocity) || 100)) / 127;
  const bus = ac.createGain();
  const t = Math.max(ac.currentTime + 0.002, Number(scheduledTime) || (ac.currentTime + 0.008));
  activeVoiceTrim = trim;
  const instrumentGain = Number(config.gain ?? 1);
  bus.gain.setValueAtTime(Math.max(0, trim * instrumentGain * velocityGain * Math.max(0, Number(trackVolume) || 0)), t);
  bus.connect(compressor);
  activeVoiceBus = bus;
  try { hit[midiNote](t); } finally { activeVoiceBus = null; activeVoiceTrim = 1; }
  setTimeout(() => { try { bus.disconnect(); } catch (error) {} }, 5000);
  return bus;
}
export function stopDrumVoice(bus, fadeSeconds = 0.02) {
  if (!ac || !bus) return;
  const now = ac.currentTime;
  try { bus.gain.cancelScheduledValues(now); bus.gain.setValueAtTime(Math.max(0.0001, bus.gain.value), now); bus.gain.linearRampToValueAtTime(0.0001, now + Math.max(0.001, fadeSeconds)); setTimeout(() => { try { bus.disconnect(); } catch (error) {} }, Math.max(10, fadeSeconds * 1000 + 20)); } catch (error) {}
}

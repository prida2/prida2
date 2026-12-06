// Shared by the home LAN server and the hosted room service. All room state is
// plain JSON. Only the server holds tokens, sample history and the race clock.
export const MAX_PLAYERS = 8;
export const ROOM_TTL = 2 * 60 * 60 * 1000;
export const QUIET_MS = 12000;
export const GRACE_MS = 45000;
const FINISH_WINDOW = 75000;
const RACE_LIMIT = 12 * 60 * 1000;
const COUNTDOWN_MS = 3500;
const ROCKET_TRAIL_TIMEOUT = 650;
const WRECK_DURATION_MS = 4200;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const COLOURS = ['#d9f55b','#70d3ec','#ed8e64','#bd9cff','#70d8aa','#fac66d','#ee99c4','#b7c7e0'];
export class RoomError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function randomBytes(n) { return globalThis.crypto.getRandomValues(new Uint8Array(n)); }
function randomHex(n) { return Array.from(randomBytes(n), b => b.toString(16).padStart(2,'0')).join(''); }
export function makeCode() { return Array.from(randomBytes(6), b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join(''); }
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const mix = (a,b,t) => a + (b-a)*t;
const wrap = a => Math.atan2(Math.sin(a),Math.cos(a));

// Coastal ring. These Catmull–Rom controls and the 35 subdivisions are
// shared with the original track. Distances here and in the game are metres.
const controls=[[-205,-315],[-25,-390],[185,-345],[365,-210],[425,-20],[360,180],[215,340],[-20,405],[-245,310],[-395,150],[-425,-65],[-350,-230]];
function catmull(a,b,c,d,t) {return .5*(2*b+(-a+c)*t+(2*a-5*b+4*c-d)*t*t+(-a+3*b-3*c+d)*t*t*t);}
function makeTrack(){
  const raw=[],n=controls.length,at=i=>controls[(i+n)%n];
  for(let i=0;i<n;i++)for(let j=0;j<35;j++){
    const t=j/35;
    raw.push([0,1].map(k=>catmull(at(i-1)[k],at(i)[k],at(i+1)[k],at(i+2)[k],t)));
  }
  raw.push(raw[0]);
  const cumulative=[0];
  for(let i=1;i<raw.length;i++)cumulative.push(cumulative[i-1]+Math.hypot(raw[i][0]-raw[i-1][0],raw[i][1]-raw[i-1][1]));
  const length=cumulative.at(-1),count=Math.ceil(length/4),points=[];
  for(let i=0,j=1;i<=count;i++){
    const d=i*length/count;
    while(j<raw.length-1 && cumulative[j]<d)j++;
    const f=(d-cumulative[j-1])/(cumulative[j]-cumulative[j-1]||1),a=raw[j-1],b=raw[j];
    points.push({x:mix(a[0],b[0],f),z:mix(a[1],b[1],f),a:Math.atan2(b[0]-a[0],b[1]-a[1])});
  }
  return {length,points,count};
}
const track=makeTrack();
export const TRACK_LENGTH=track.length;
export const GATE_COUNT=12;
export const START_D=36;
export function courseAt(d){
  const f=((d%TRACK_LENGTH+TRACK_LENGTH)%TRACK_LENGTH)/TRACK_LENGTH*track.count;
  const i=Math.min(track.count-1,Math.floor(f)),a=track.points[i],b=track.points[i+1],t=f-i;
  return {x:mix(a.x,b.x,t),z:mix(a.z,b.z,t),a:a.a+wrap(b.a-a.a)*t};
}
const gates=Array.from({length:GATE_COUNT},(_,i)=>courseAt(START_D+(i+1)*TRACK_LENGTH/GATE_COUNT));
function gridPose(grid){
  const at=courseAt(START_D-Math.floor(grid/2)*5.6),lane=(grid%2===0?-2:2);
  return {x:at.x+Math.cos(at.a)*lane,z:at.z-Math.sin(at.a)*lane,a:at.a,speed:0,bodyY:null,bodyPitch:0,bodyRoll:0};
}
function routePosition(x,z){
  let best=Infinity,ordinal=0;
  // About 641 short segments for this circuit. Projection avoids standings
  // jumping at the start seam or changing with the number of submitted poses.
  for(let i=0;i<track.count;i++){
    const a=track.points[i],b=track.points[i+1],dx=b.x-a.x,dz=b.z-a.z;
    const t=clamp(((x-a.x)*dx+(z-a.z)*dz)/(dx*dx+dz*dz),0,1);
    const score=(x-a.x-t*dx)**2+(z-a.z-t*dz)**2;
    if(score<best){best=score;ordinal=i+t;}
  }
  return {d:ordinal*TRACK_LENGTH/track.count,dist:Math.sqrt(best)};
}
function gateCrossing(old,pose,gate){
  const fx=Math.sin(gate.a),fz=Math.cos(gate.a);
  const side=p=>(p.x-gate.x)*fx+(p.z-gate.z)*fz;
  const a=side(old),b=side(pose);
  if(a>0||b<=0||b-a<.001)return null;
  const f=clamp(-a/(b-a),0,1);
  const x=mix(old.x,pose.x,f)-gate.x,z=mix(old.z,pose.z,f)-gate.z;
  return Math.abs(x*fz-z*fx)<=15 ? f : null;
}

function profile(body,grid){
  const raw=typeof body.name==='string'?body.name:'';
  const clean=raw.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,'').trim().replace(/\s+/gu,' ');
  const name=Array.from(clean).slice(0,20).join('')||'Driver '+(grid+1);
  const color=typeof body.color==='string'&&/^#[a-f0-9]{6}$/i.test(body.color)?body.color:COLOURS[grid%COLOURS.length];
  const vehicleModel = ['coast','rally','muscle','roadster'].includes(body.vehicleModel) ? body.vehicleModel : 'coast';
  const evStage = vehicleModel === 'roadster' && [1,2,3].includes(body.evStage) ? body.evStage : 0;
  return {name,color:color.toLowerCase(),vehicleModel,evStage,appearance:roomAppearance(body.appearance)};
}
// Only paint and wheel selections cross the room boundary; the local tune
// continues to determine handling. Room marker colors stay distinct.
const appearanceOptions={
  roofFinish:['body','carbon','accent'],
  livery:['solid','twin','sash','center','offset','chevron','club','checker','split','touring'],
  wheelStyle:['split','mesh','disc','five','blade','star','rally','triad','multispoke'],
  rim:['silver','black','gold','white','copper','gunmetal','red','blue'],
  tireStyle:['road','track','letter']
};
function roomAppearance(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const result={};
  for(const field of ['paint','accent','hoodColor','roofColor','lowerColor']){
    const color=value[field];
    if(typeof color==='string'&&/^#[a-f0-9]{6}$/i.test(color))result[field]=color.toLowerCase();
    else if(field!=='paint'&&color==='auto')result[field]='auto';
  }
  for(const [field,choices] of Object.entries(appearanceOptions)){
    if(choices.includes(value[field]))result[field]=value[field];
  }
  return Object.keys(result).length?result:null;
}

function newPlayer(body,grid,now){
  const key=validClientKey(body.clientKey)?body.clientKey:null;
  return {wrecked:false,wreckSerial:0,wreckBurst:null,id:randomHex(8),token:randomHex(24),clientKey:key,...profile(body,grid),grid,ready:false,cruising:false,retired:false,
    checkpoint:0,finishMs:null,progress:0,seenAt:now,sampleAt:now,seq:-1,posRev:0,rocketPower:0,...gridPose(grid)};
}
function validClientKey(key){return typeof key==='string'&&/^[a-zA-Z0-9_-]{22,128}$/.test(key);}
function eligible(p,now){return now-p.seenAt<=QUIET_MS&&!p.left;}
function racing(room){return room.phase==='racing'||room.phase==='countdown';}
function active(p){return !p.retired&&p.finishMs===null;}
function advanceClock(room,now){
  if(room.phase==='lobby'){
    room.players=room.players.filter(p=>now-p.seenAt<=GRACE_MS);
  }
  if(room.phase==='countdown'&&now>=room.startAt)room.phase='racing';
  if(racing(room)){
    for(const p of room.players)if(active(p)&&now-p.seenAt>GRACE_MS){p.retired=true;p.speed=0;}
    if(now>=room.endAt||!room.players.some(active)){
      for(const p of room.players)if(active(p)){p.retired=true;p.speed=0;}
      room.phase='results';room.endAt=Math.min(now,room.endAt);
    }
  }
  const here=room.players.filter(p=>eligible(p,now));
  if(here.length&&!here.some(p=>p.id===room.hostId))room.hostId=here[0].id;
}
function ranks(a,b){
  if(a.finishMs!==null&&b.finishMs!==null)return a.finishMs-b.finishMs||a.grid-b.grid;
  if(a.finishMs!==null||b.finishMs!==null)return a.finishMs!==null?-1:1;
  return Number(a.retired)-Number(b.retired)||b.checkpoint-a.checkpoint||b.progress-a.progress||a.grid-b.grid;
}
export function getRoomSnapshot(room,now=Date.now()){
  const ranked=[...room.players].sort(ranks);
  return {code:room.code,publicMatch:!!room.publicMatch,phase:room.phase,raceId:room.raceId,hostId:room.hostId,startAt:room.startAt,endAt:room.endAt,
    maxPlayers:MAX_PLAYERS,length:TRACK_LENGTH,checkpoints:GATE_COUNT,
    players:room.players.map(p=>({id:p.id,name:p.name,color:p.color,...(p.appearance?{appearance:p.appearance}:{}),vehicleModel:p.vehicleModel??'coast',evStage:p.evStage??0,grid:p.grid,ready:p.ready,cruising:!!p.cruising,connected:eligible(p,now),
      x:p.x,z:p.z,a:p.a,speed:p.speed,bodyY:p.bodyY??null,bodyPitch:p.bodyPitch||0,bodyRoll:p.bodyRoll||0,posRev:p.posRev,checkpoint:p.checkpoint,progress:p.progress,
      wrecked:p.wrecked===true,
      wreckBurst:p.wreckBurst&&now-p.wreckBurst.at<WRECK_DURATION_MS?p.wreckBurst:null,
      rocketPower:active(p)&&now-p.sampleAt<=ROCKET_TRAIL_TIMEOUT ? p.rocketPower??0 : 0,
      finishMs:p.finishMs,retired:p.retired,rank:ranked.indexOf(p)+1}))};
}
function result(room,p,now,includeToken=false){
  const response={snapshot:getRoomSnapshot(room,now),playerId:p.id,serverNow:now};
  if(includeToken)response.token=p.token;
  return response;
}
export function acceptsMatch(room,now){
  if(!room.publicMatch || room.phase !== 'lobby')return false;
  const present=room.players.filter(p=>!p.left && now-p.seenAt<=GRACE_MS);
  return present.length<MAX_PLAYERS && present.some(p=>eligible(p,now));
}
export function createRoom(code,body={},now=Date.now(),publicMatch=false){
  const p=newPlayer(body,0,now);
  const room={code,publicMatch,hostId:p.id,phase:'lobby',raceId:0,startAt:null,endAt:null,updatedAt:now,players:[p]};
  return {room,response:result(room,p,now,true)};
}
function moveToGate(p,now){
  const pose=p.checkpoint>0?courseAt(START_D+TRACK_LENGTH*p.checkpoint/GATE_COUNT+3):gridPose(p.grid);
  Object.assign(p,pose,{wrecked:false,speed:0,bodyY:null,bodyPitch:0,bodyRoll:0,rocketPower:0,sampleAt:now,travelCredit:3,posRev:p.posRev+1});
  p.progress=p.checkpoint*TRACK_LENGTH/GATE_COUNT;
}
function acceptPose(room,p,body,now){
  const pose=body.pose,seq=body.seq;
  const cruising=room.phase==='lobby'&&p.cruising;
  if(!pose||(!cruising&&(room.phase!=='racing'||!active(p)||body.raceId!==room.raceId)))return;
  if(!Number.isSafeInteger(seq)||seq<0||seq<=p.seq)return;
  p.seq=seq;
  if((body.posRev!==undefined&&body.posRev!==p.posRev)||(pose.posRev!==undefined&&pose.posRev!==p.posRev))return;
  if(!['x','z','a','speed'].every(k=>Number.isFinite(pose[k]))||pose.x< -2422||pose.x>550||pose.z< -1372||pose.z>2202||Math.abs(pose.speed)>175){p.posRev++;return;}
  const elapsed=Math.max(0,now-p.sampleAt),length=Math.hypot(pose.x-p.x,pose.z-p.z);
  // Retain a small finite allowance for packet jitter. Repeated samples at the
  // same timestamp cannot accrue unlimited distance. Long gaps require re-sync.
  const credit=Math.min(150,Math.min(1.2,elapsed/1000)*138+(p.travelCredit??3));
  if(length>credit+.04){p.posRev++;return;}
  const gate=cruising?null:gates[p.checkpoint];
  const cross=gate&&gateCrossing(p,pose,gate);
  if(cross!==null&&cross!==undefined){
    p.checkpoint++;
    if(p.checkpoint===GATE_COUNT){
      p.finishMs=Math.max(0,Math.round(mix(Math.max(room.startAt,p.sampleAt),now,cross)-room.startAt));
      p.progress=TRACK_LENGTH;
      room.endAt=Math.min(room.endAt,now+FINISH_WINDOW);
    }
  }
  if(!cruising&&p.finishMs===null){
    const next=routePosition(pose.x,pose.z),last=p.checkpoint*TRACK_LENGTH/GATE_COUNT;
    if(next.dist<=48){
      let relative=next.d-START_D-last;
      if(relative< -TRACK_LENGTH/2)relative+=TRACK_LENGTH;
      if(relative>TRACK_LENGTH/2)relative-=TRACK_LENGTH;
      p.progress=last+clamp(relative,0,TRACK_LENGTH/GATE_COUNT-.001);
    }
    else p.progress=Math.max(p.progress,last);
  }
  const power=pose.rocketPower;
  const rocketPower=p.vehicleModel==='roadster' && p.evStage===3 &&
    Number.isFinite(power) && power>=0 && power<=1 ? power : 0;
  // Optional visual state from the suspension. Horizontal race validation remains independent.
  const bodyY=Number.isFinite(pose.bodyY)&&pose.bodyY>=-40&&pose.bodyY<=950?pose.bodyY:null;
  const angle=n=>Number.isFinite(n)?clamp(n,-Math.PI,Math.PI):0;
  // Record the transition only after sequence, position revision and movement checks.
  if(typeof pose.wrecked==='boolean'){
    if(pose.wrecked&&!p.wrecked){
      p.wreckSerial=(p.wreckSerial||0)+1;
      p.wreckBurst={id:p.wreckSerial,at:now,x:pose.x,y:bodyY,z:pose.z,a:wrap(pose.a)};
    }
    p.wrecked=pose.wrecked;
  }
  Object.assign(p,{x:pose.x,z:pose.z,a:wrap(pose.a),bodyY,bodyPitch:angle(pose.bodyPitch),bodyRoll:angle(pose.bodyRoll),speed:clamp(pose.speed,-45,150),rocketPower,sampleAt:now,travelCredit:Math.min(8,Math.max(0,credit-length))});
}
function startRace(room,now){
  const participants=room.players.filter(p=>eligible(p,now));
  if(participants.length<2)throw new RoomError(409,'At least two drivers are needed to start.');
  if(participants.some(p=>!p.ready))throw new RoomError(409,'Wait for all drivers to select Ready.');
  room.players=participants;
  room.raceId++;room.phase='countdown';room.startAt=now+COUNTDOWN_MS;room.endAt=room.startAt+RACE_LIMIT;
  room.players.forEach((p,grid)=>Object.assign(p,{grid,wrecked:false,wreckBurst:null,cruising:false,retired:false,checkpoint:0,finishMs:null,progress:0,seq:-1,posRev:0,travelCredit:3,sampleAt:room.startAt,rocketPower:0,...gridPose(grid)}));
}
function resetRace(room,now){
  room.phase='lobby';room.startAt=null;room.endAt=null;
  room.players=room.players.filter(p=>!p.left&&now-p.seenAt<=GRACE_MS);
  room.players.forEach((p,grid)=>Object.assign(p,{grid,wrecked:false,wreckBurst:null,ready:false,cruising:false,retired:false,checkpoint:0,finishMs:null,progress:0,posRev:0,rocketPower:0,...gridPose(grid)}));
}

export function applyRoom(room,action,body={},now=Date.now()){
  if(!body||typeof body!=='object'||Array.isArray(body))throw new RoomError(400,'Invalid request.');
  if(now-room.updatedAt>ROOM_TTL)throw new RoomError(410,'This room has closed. Create a new room.');
  // Authenticate before touching another driver's timeouts or membership.
  let p;
  if(action!=='join'){
    if(typeof body.token!=='string'||!(p=room.players.find(q=>q.token===body.token&&!q.left)))
      throw new RoomError(401,'Your place in this room is no longer available.');
  }
  // An overdue driver cannot return to a live race after the grace period.
  // The grid entry is kept as DNF so final standings remain complete.
  advanceClock(room,now);
  if(action==='join'){
    if(validClientKey(body.clientKey))p=room.players.find(q=>q.clientKey===body.clientKey&&!q.left);
    if(!p){
      if(room.phase!=='lobby')throw new RoomError(409,'The race has started. Wait for the next race.');
      if(!room.players.length)throw new RoomError(410,'This room has closed. Create a new room.');
      if(room.players.length>=MAX_PLAYERS)throw new RoomError(409,'All eight places are taken.');
      const used=new Set(room.players.map(q=>q.grid));
      let grid=0;while(used.has(grid))grid++;
      p=newPlayer(body,grid,now);
      const colours=new Set(room.players.map(q=>q.color.toLowerCase()));
      if(colours.has(p.color))p.color=COLOURS.find(c=>!colours.has(c))||p.color;
      room.players.push(p);
    }
    p.seenAt=room.updatedAt=now;
    return result(room,p,now,true);
  }
  if(!room.players.includes(p))throw new RoomError(410,'Your connection timed out. Rejoin the room.');
  p.seenAt=now;
  const staleRace=body.raceId!==undefined&&body.raceId!==room.raceId;
  switch(action){
    case 'sync':
      if(room.phase==='lobby'&&!staleRace&&typeof body.cruising==='boolean'&&body.cruising!==p.cruising){
        p.cruising=body.cruising;
        Object.assign(p,{sampleAt:now,travelCredit:8,seq:-1,speed:0,bodyY:null,bodyPitch:0,bodyRoll:0,rocketPower:0});
      }
      if(!staleRace)acceptPose(room,p,body,now);
      break;
    case 'ready':
      if(room.phase!=='lobby')throw new RoomError(409,'You can change your ready status before the race starts.');
      if(typeof body.ready!=='boolean')throw new RoomError(400,'Set the driver’s ready status.');
      p.ready=body.ready;break;
    case 'start':
      if(p.id!==room.hostId)throw new RoomError(403,'Only the host can start the race.');
      if(room.phase==='lobby'&&!staleRace)startRace(room,now);
      else if(room.phase==='results')throw new RoomError(409,'Return to the room first.');
      break;
    case 'rescue':
      if((room.phase==='racing'||(room.phase==='lobby'&&p.cruising))&&!staleRace&&active(p))moveToGate(p,now);
      break;
    case 'reset':
      if(p.id!==room.hostId)throw new RoomError(403,'Only the host can reopen the room.');
      if(room.phase==='results'&&!staleRace)resetRace(room,now);
      else if(room.phase!=='lobby')throw new RoomError(409,'The race is still in progress.');
      break;
    case 'leave':
      p.left=true;p.retired=true;p.speed=0;p.rocketPower=0;
      if(room.phase==='lobby')room.players=room.players.filter(q=>q!==p);
      break;
    default: throw new RoomError(404,'Unknown room action.');
  }
  advanceClock(room,now);room.updatedAt=now;
  return result(room,p,now);
}

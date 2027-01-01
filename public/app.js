import { api, badPassword, derive, gate } from './auth.js'

const $=i=>document.getElementById(i), pad=n=>String(n).padStart(2,'0');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ymd=d=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`, today=()=>ymd(new Date());
const WD='日一二三四五六', wd=s=>new Date(s+'T00:00').getDay();
const fd=s=>{if(!/^\d{4}-\d\d-\d\d$/.test(s||''))return '未填日期';const[y,m,d]=s.split('-');return (y===today().slice(0,4)?'':y+'/')+`${+m}/${+d}（${WD[wd(s)]}）`};
const int=v=>{const n=Math.round(Number(v));return Number.isFinite(n)?n:0}, nt=v=>'NT$'+int(v).toLocaleString('en-US');
const uid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,8);
const COLS=['courses','students','sessions','payments','plans'];
const empty=()=>({courses:{},students:{},sessions:{},payments:{},plans:{},settings:{}});
const TPL='{家長}您好，{學員}的足球課{堂數}，提醒您可以安排續報。{方案}有任何問題歡迎跟我說，謝謝！';

/* ---------- 資料 ---------- */
const real=empty(); let me=null, status='load', loaded=0;
const S=()=>real, list=c=>Object.entries(S()[c]).map(([id,d])=>({...d,id}));
const cfg=()=>S().settings.main||{}, low=()=>Math.max(1,int(cfg().low||1));
const ready=()=>status==='ok';
const why=e=>e?.message||'沒有存檔，請再試一次。';
const expired=e=>{ if(e?.status===401&&me)relogin(); return e };
async function load(){
  try{
    const d=await api('GET','/data'), map=(a,f=x=>x)=>Object.fromEntries(a.map(({id,...x})=>[id,f({...x,test:!!x.test,...('active' in x?{active:!!x.active}:{})})]));
    real.courses=map(d.courses); real.plans=map(d.plans); real.payments=map(d.payments);
    real.students=map(d.students,s=>{ const n=s.notice&&JSON.parse(s.notice); return {...s,notice:n&&!n.cancelled?n:null} });
    real.sessions=map(d.sessions,s=>({...s,studentIds:s.studentIds?s.studentIds.split(','):[]}));
    const {tpl,...m}=d.settings; real.settings={main:tpl?{...m,tpl}:m}; status='ok'; loaded=Date.now();
  }catch(e){ expired(e); if(status!=='ok')status='off' }
  render();
}
async function write(op,path,data){
  const [c,id]=path.split('/'), exp=c==='sessions'?real.sessions[id]?.studentIds||[]:null; // 點名：附上畫面上原本的名單，別的畫面改過就會被擋下
  try{
    if(op==='update') data.notice?await api('PUT',`/${path}/notice`,data.notice):await api('DELETE',`/${path}/notice`);
    else if(op==='delete') await api('DELETE','/'+path+(exp?'?expect='+encodeURIComponent(exp.join(',')):''));
    else await api('PUT','/'+path,exp?{...data,expect:exp}:data);
  }catch(e){ throw expired(e) }
  if(c==='students'&&op==='set')return load(); // 兄弟姊妹共用的家長資料也要一起更新
  if(op==='delete')delete real[c][id]; else real[c][id]=op==='update'?{...real[c][id],...data}:data;
  render();
}
const conflict=e=>e?.status===409&&String(e.message).includes('其他畫面');
async function save(op,path,data,msg,undo){ try{ await write(op,path,data); if(msg)toast(msg,undo); return true }catch(e){ if(conflict(e)){delete drafts[path.split('/')[1]];load()} if(e?.status!==401)toast(why(e)); return false } }
async function remove(path,msg){ const [c,id]=path.split('/'), old=S()[c][id]; return save('delete',path,null,msg,()=>save('set',path,old,'已復原')) }

/* ---------- 計算 ---------- */
function calc(){
  // 剩餘堂數算到今天為止：未來日期的繳費與上課，到了那天才計入，和明細的逐筆剩餘一致
  const m={}, t=today(); for(const id in S().students)m[id]={paid:0,used:0,last:'',plan:null};
  for(const p of list('payments')){ const k=m[p.studentId]; if(!k)continue; if(p.date<=t)k.paid+=int(p.lessons); if(p.kind!=='adjust'&&p.date>=(k.plan?.date||''))k.plan=p }
  for(const s of list('sessions'))if(s.date<=t)for(const i of s.studentIds||[]){ const k=m[i]; if(!k)continue; k.used++; if(s.date>k.last)k.last=s.date }
  for(const k of Object.values(m)){ k.left=k.paid-k.used; k.lv=!k.paid&&!k.used?'new':k.left<=0?'r':k.left<=low()?'y':'ok' }
  return m;
}
const say=n=>n>0?`剩 ${n} 堂`:n===0?'已用完':`欠 ${-n} 堂`;
const byName=(a,b)=>String(a.name).localeCompare(String(b.name),'zh-Hant');
const kids=(on=true)=>list('students').filter(s=>(s.active!==false)===on).sort(byName);
const dup=(c,n)=>list(c).filter(x=>x.name===n).length>1;
const sName=s=>!s?'已刪除':dup('students',s.name)?`${s.name}（${s.parentName||s.school||'未填家長'}）`:s.name;
const cName=c=>dup('courses',c.name)?`${c.name}（${when(c)}）`:c.name;
const courseName=id=>S().courses[id]?cName(S().courses[id]):'已刪除的課程';
const byDay=(a,b)=>((a.weekday+6)%7)-((b.weekday+6)%7)||String(a.start||'').localeCompare(b.start||'');
const when=c=>`每週${WD[c.weekday]??'？'}${c.start?' '+c.start+(c.end?'–'+c.end:''):''}`;
const planTxt=p=>`${int(p.lessons)} 堂 ${int(p.price).toLocaleString('en-US')} 元`;
function message(s,k){
  const ps=list('plans').sort((a,b)=>a.lessons-b.lessons), v={家長:s.parentName||'家長',學員:s.name,堂數:k.left>0?`剩下 ${k.left} 堂`:k.left===0?'堂數已經用完':`堂數已經用完，另有 ${-k.left} 堂待補繳`,方案:ps.length?`目前方案：${ps.map(planTxt).join('、')}。`:''};
  return (cfg().tpl||TPL).replace(/\{(家長|學員|堂數|方案)\}/g,(_,x)=>v[x]);
}
function ledger(){
  const a=[]; for(const p of list('payments'))a.push({date:p.date,sid:p.studentId,type:p.kind==='adjust'?'adjust':'pay',n:int(p.lessons),amt:p.kind==='adjust'?null:int(p.amount),label:p.kind==='adjust'?'調整':'繳費',more:[p.planName,p.method,p.note].filter(Boolean).join('・'),o:0});
  for(const s of list('sessions'))for(const i of s.studentIds||[])a.push({date:s.date,sid:i,type:'use',n:-1,amt:null,label:'上課',more:courseName(s.courseId),o:1});
  a.sort((x,y)=>x.date<y.date?-1:x.date>y.date?1:x.o-y.o); const run={}; for(const e of a)e.bal=run[e.sid]=(run[e.sid]||0)+e.n;
  return a.reverse();
}

/* ---------- 畫面 ---------- */
const VIEWS=['overview','attendance','students','courses','fees','ledger','account'];
let view='overview', att={date:today(),course:''}, drafts={}, stF='on', lgN=150, form=null;
const shirt=(n,lv)=>{const[f,t]={ok:['#fff','#0f4526'],y:['#ffd21f','#13211a'],r:['#c8202f','#fff'],new:['#ffffff2e','#fff']}[lv];return `<svg class="kit" viewBox="0 0 64 62" aria-hidden="true"><path d="M20 3 6 10 0 25l11 5 3-4v33h36V26l3 4 11-5-6-15-14-7C41 9 23 9 20 3Z" fill="${f}"${lv==='new'?' stroke="#fff" stroke-dasharray="4 3"':''}/><path d="M44 3 58 10l6 15-11 5-3-4v33h-9Z" fill="#000" opacity=".1"/><text x="32" y="43" fill="${t}">${n}</text></svg>`};
const set=(id,h)=>{ const e=$(id); if(e._h===h)return; const f=e.contains(document.activeElement)&&document.activeElement.dataset.k; e._h=h; e.innerHTML=h; if(f)[...e.querySelectorAll('[data-k]')].find(x=>x.dataset.k===f)?.focus() };
const none=t=>`<li class="none">${t}</li>`;

const R={
 overview(){
  const m=calc(), ks=kids(), a=ks.map(s=>({s,k:m[s.id]})).sort((x,y)=>(x.k.lv==='new')-(y.k.lv==='new')||x.k.left-y.k.left);
  const gone=kids(false).map(s=>({s,k:m[s.id]})).filter(x=>x.k.left<0); // 已停課但還欠堂，仍要追蹤
  const w=[...a.filter(x=>x.k.lv==='y'||x.k.lv==='r'),...gone].sort((x,y)=>x.k.left-y.k.left), one=w.filter(x=>x.k.lv==='y').length, out=w.length-one;
  const done=x=>x.s.notice&&x.s.notice.paid===x.k.paid&&x.s.notice.left===x.k.left;
  if(!ready()){ $('ovT').textContent=status==='off'?'目前連不上資料庫':'正在讀取資料'; $('ovS').textContent=''; set('warn',''); set('key',''); set('pitch',status==='off'?'<div class="blank"><p>請檢查網路後再試一次。</p><button data-act="reload">重新讀取</button></div>':''); return }
  const has=c=>list(c).length>0, steps=[['建立課程',has('courses'),'course'],['設定購買方案',has('plans'),'plan'],['新增學員與家長',has('students'),'student'],['記錄第一筆繳費',has('payments'),'payment'],['第一次點名',has('sessions'),'']];
  const setup=steps.some(x=>!x[1]);
  $('ovT').textContent=!ks.length?'還沒有學員':one?`${one} 位學員只剩 ${low()>1?low()+' 堂以下':'1 堂課'}`:out?`${out} 位學員的堂數已用完`:'目前沒有學員需要續報';
  const td=list('courses').filter(c=>c.active!==false&&c.weekday===new Date().getDay()).sort(byDay);
  $('ovS').textContent=`今天 ${fd(today())}，`+(td.length?'有 '+td.map(c=>c.name+(c.start?' '+c.start:'')).join('、'):'沒有排課')+(one&&out?`。另有 ${out} 位已用完`:'')+'。';
  set('warn',(setup?`<h2>開始使用</h2><ol class="steps">${steps.map(([t,ok,k])=>`<li${ok?' class="ok"':''}><span>${t}</span>${ok?'<span>完成</span>':k?`<button data-act="form" data-kind="${k}">新增</button>`:'<a class="btn" href="#attendance">點名</a>'}</li>`).join('')}</ol>`:'')
   +(ks.length?`<h2${setup?' style="margin-top:12px"':''}>要通知的家長</h2>`:'')
   +(w.length?w.sort((x,y)=>!!done(x)-!!done(y)).map(x=>{const{s,k}=x,d=done(x),t=message(s,k),id=esc(s.id);return `<div class="card ${d?'':k.lv}"><div class="hd"><b>${esc(sName(s))}${s.active===false?'<span class="tag">已停課</span>':''}</b><span class="num">${say(k.left)}</span></div><p>${esc([s.parentName||'未填家長',s.parentRel,s.parentPhone,s.parentLine&&'LINE：'+s.parentLine].filter(Boolean).join('・'))}</p>${d?`<div class="row" style="margin-top:8px;justify-content:space-between"><p>${fd(s.notice.date)}已通知</p><button data-act="unnotice" data-id="${id}" data-k="u${id}">改回未通知</button></div>`:`<p class="msg">${esc(t)}</p><div class="row"><button data-act="copy" data-id="${id}" data-k="c${id}">複製訊息</button><a class="btn" target="_blank" rel="noopener" href="https://line.me/R/share?text=${encodeURIComponent(t)}" data-k="l${id}">用 LINE 開啟</a><button data-act="notice" data-id="${id}" data-k="n${id}">標記已通知</button></div>`}</div>`}).join(''):ks.length?`<p class="mute">剩 ${low()} 堂以下的學員會出現在這裡。</p>`:''));
  set('pitch',a.length?`<ul class="kits">${a.map(({s,k})=>`<li><button data-act="to-ledger" data-id="${esc(s.id)}" data-k="k${esc(s.id)}" aria-label="${esc(s.name)}，${k.lv==='new'?'尚未購課':say(k.left)}，看明細">${shirt(k.left,k.lv)}<span>${esc(s.name)}</span></button></li>`).join('')}</ul>`:'<div class="blank"><p>新增學員後，每個人會是一件球衣，背號就是剩餘堂數。</p><button data-act="seed">載入測試資料</button></div>');
  set('key',a.length?`<span>背號是剩餘堂數</span><span>黃色：剩 ${low()} 堂${low()>1?'以下':''}</span><span>紅色：已用完或欠堂</span>${a.some(x=>x.k.lv==='new')?'<span>虛線：尚未購課</span>':''}`:'');
 },
 attendance(){
  const cs=list('courses').filter(c=>c.active!==false||c.id===att.course).sort(byDay), d=wd(att.date);
  if(!S().courses[att.course])att.course=(cs.find(c=>c.weekday===d)||cs[0])?.id||'';
  if($('att-date').value!==att.date)$('att-date').value=att.date;
  set('att-courses',cs.map(c=>`<button data-act="att-course" data-id="${esc(c.id)}" data-k="${esc(c.id)}" aria-pressed="${c.id===att.course}">${esc(cName(c))}</button>`).join('')||'<button data-act="form" data-kind="course">先新增一個課程</button>');
  const c=S().courses[att.course], key=att.course+'_'+att.date, old=S().sessions[key], sel=picked(), m=calc(), q=$('att-q').value.trim();
  $('att-hint').textContent=!c?'':`${fd(att.date)}・${when(c)}${c.place?'・'+c.place:''}`+(c.weekday!==d?`。注意：這天不是週${WD[c.weekday]}。`:old?'。這堂課已經點過名，修改後再儲存即可。':'');
  const was=new Set(old?.studentIds||[]); // 修改舊點名時，原名單上的學員（包括已停課的）一直顯示
  const all=list('students').filter(s=>s.active!==false||sel.has(s.id)||was.has(s.id)).sort(byName), show=all.filter(s=>!q||String(s.name).includes(q));
  const base=s=>m[s.id].left+(old&&old.date<=today()&&was.has(s.id)?1:0);
  set('att-kids',show.map(s=>{const b=base(s),on=sel.has(s.id),a=on?b-1:b;return `<button data-act="att-kid" data-id="${esc(s.id)}" data-k="${esc(s.id)}" aria-pressed="${on}"><i></i><span>${esc(sName(s))}<small${!on&&a<=0?' class="red"':''}>${on?`${b} → ${a} 堂`:m[s.id].lv==='new'?'尚未購課':say(a)}</small></span></button>`}).join('')||`<p class="none">${all.length?'找不到這個名字。':'還沒有學員，請先到「學員」新增。'}</p>`);
  const n=[...sel].filter(i=>S().students[i]).length, owe=all.filter(s=>sel.has(s.id)&&base(s)<1);
  $('att-n').textContent=`${n} 位上課`; $('att-s').textContent=owe.length?`堂數不足：${owe.map(s=>s.name).join('、')}`:drafts[key]?'尚未儲存':'';
  $('att-del').hidden=!old; $('att-save').textContent=old?'更新點名':'儲存並扣堂'; $('att-save').disabled=!c||!ready()||(!n&&!old)||busy;
  set('att-list',list('sessions').sort((a,b)=>a.date<b.date?1:-1).slice(0,40).map(s=>`<li><div class="gr"><b>${fd(s.date)}　${esc(courseName(s.courseId))}</b><p>${(s.studentIds||[]).length} 位：${esc((s.studentIds||[]).map(i=>sName(S().students[i])).join('、'))}</p></div><button data-act="att-open" data-id="${esc(s.id)}" data-k="o${esc(s.id)}">修改</button></li>`).join('')||none('點名儲存後，每次上課的名單會列在這裡。'));
 },
 students(){
  const norm=x=>String(x).toLowerCase().replace(/[\s\-()]/g,''), m=calc(), q=norm($('st-q').value.trim()); // 電話 0900-000-001 用 0900000001 也找得到
  for(const b of $('st-f').children)b.setAttribute('aria-pressed',b.dataset.v===stF);
  const a=kids(stF==='on'), sh=a.filter(s=>!q||norm([s.name,s.parentName,s.parentPhone,s.parentLine,s.school].join('|')).includes(q));
  set('st-list',sh.map(s=>{const k=m[s.id],id=esc(s.id);return `<li class="${stF}"><div class="gr"><b>${esc(s.name)}</b><span class="tag ${k.lv==='y'||k.lv==='r'?k.lv:''}">${k.lv==='new'?'尚未購課':say(k.left)}</span><p>${esc([age(s.birth),s.school,s.note].filter(Boolean).join('・')||'未填基本資料')}</p></div><div class="gr"><p style="color:var(--ink)">家長：${esc([s.parentName||'未填',s.parentRel].filter(Boolean).join('，'))}</p><p>${esc([s.parentPhone,s.parentLine&&'LINE：'+s.parentLine,s.parentEmail].filter(Boolean).join('・')||'未填聯絡方式')}</p></div><div class="row"><button data-act="form" data-kind="payment" data-sid="${id}" data-k="p${id}">繳費</button><button data-act="to-ledger" data-id="${id}" data-k="l${id}">明細</button><button data-act="form" data-kind="student" data-id="${id}" data-k="e${id}">編輯</button></div></li>`}).join('')||none(a.length?'找不到符合的學員。':stF==='on'?'還沒有學員。按「新增學員」填寫小朋友與家長資料。':'沒有停課的學員。'));
 },
 courses(){
  const n={},l={}; for(const s of list('sessions')){n[s.courseId]=(n[s.courseId]||0)+1;if(s.date>(l[s.courseId]||''))l[s.courseId]=s.date}
  set('co-list',list('courses').sort((a,b)=>(a.active===false)-(b.active===false)||byDay(a,b)).map(c=>`<li class="${c.active===false?'off':''}"><div class="gr"><b>${esc(c.name)}</b>${c.active===false?'<span class="tag">已停開</span>':''}<p>${esc([when(c),c.place,c.note].filter(Boolean).join('・'))}</p></div><p>${n[c.id]?`上過 ${n[c.id]} 次，最近 ${fd(l[c.id])}`:'還沒有上課紀錄'}</p><div class="row"><button data-act="att-go" data-id="${esc(c.id)}">點名</button><button data-act="form" data-kind="course" data-id="${esc(c.id)}">編輯</button></div></li>`).join('')||none('還沒有課程。每週固定的一個時段就是一個課程，例如週二班。'));
 },
 fees(){
  set('pl-list',list('plans').sort((a,b)=>a.lessons-b.lessons).map(p=>`<button data-act="form" data-kind="plan" data-id="${esc(p.id)}" data-k="${esc(p.id)}" aria-label="編輯方案 ${esc(p.name)}"><p>${esc(p.name)}</p><span class="num">${int(p.lessons)} <small>堂</small></span><p>${nt(p.price)}，每堂 ${nt(p.price/Math.max(1,p.lessons))}</p></button>`).join('')||'<p class="mute">還沒有方案。例如「10 堂」對應一個價錢，記錄繳費時就能直接選。</p>');
  const mo=today().slice(0,7), ps=list('payments').sort((a,b)=>a.date<b.date?1:a.date>b.date?-1:0);
  $('pay-sum').textContent=`本月收款 ${nt(ps.filter(p=>p.kind!=='adjust'&&String(p.date).startsWith(mo)).reduce((t,p)=>t+int(p.amount),0))}`;
  set('pay-list',ps.slice(0,100).map(p=>{const j=p.kind==='adjust',n=int(p.lessons);return `<li><div class="gr"><b>${esc(sName(S().students[p.studentId]))}</b><p>${esc([fd(p.date),j?'堂數調整':p.planName,p.method,p.note].filter(Boolean).join('・'))}</p></div><span class="num" style="font-size:20px">${n>0?'+':''}${n} 堂${j?'':'　'+nt(p.amount)}</span><button data-act="form" data-kind="${j?'adjust':'payment'}" data-id="${esc(p.id)}">編輯</button></li>`}).join('')||none('還沒有繳費紀錄。'));
 },
 ledger(){
  const cur=$('lg-st').dataset.v||''; set('lg-st','<option value="">全部學員</option>'+list('students').sort(byName).map(s=>`<option value="${esc(s.id)}">${esc(sName(s))}</option>`).join('')); $('lg-st').value=S().students[cur]?cur:'';
  const rows=lgRows(), sid=$('lg-st').value, plus=rows.filter(e=>e.n>0).reduce((t,e)=>t+e.n,0), use=rows.filter(e=>e.type==='use').length, amt=rows.reduce((t,e)=>t+(e.amt||0),0);
  set('lg-sum',`<div>增加堂數<span class="num">${plus}</span></div><div>上課扣堂<span class="num">${use}</span></div><div>繳費金額<span class="num">${nt(amt)}</span></div>${sid?`<div>目前剩餘<span class="num">${calc()[sid].left}</span></div>`:''}`);
  set('lg-b',rows.slice(0,lgN).map(e=>`<tr><td>${fd(e.date)}</td><td>${esc(sName(S().students[e.sid]))}</td><td>${esc(e.label+(e.more?'：'+e.more:''))}</td><td class="n${e.n>0?' plus':''}">${e.n>0?'+':''}${e.n}</td><td class="n">${e.amt==null?'':nt(e.amt)}</td><td class="n">${e.bal}</td></tr>`).join(''));
  $('lg').hidden=!rows.length; $('lg-0').hidden=!!rows.length; $('lg-0').textContent='沒有符合的紀錄。繳費和點名之後，每一筆增減都會列在這裡。'; $('lg-more').hidden=rows.length<=lgN;
 }
};
R.account=()=>{
  $('ac-me').textContent=`${me.name}（${me.account}）${me.isAdmin?'，管理員':''}`; $('pw-user').value=me.account; $('ac-admin').hidden=!me.isAdmin;
  if(!me.isAdmin)return; const dt=t=>fd(ymd(new Date(t))), now=Date.now();
  set('ac-list',!users?none('正在讀取'):users.users.map(u=>{const id=esc(u.id),wait=!u.ready,live=u.inviteUntil>now;return `<li class="${u.active?'':'off'}"><div class="gr"><b>${esc(u.name)}</b>${u.isAdmin?'<span class="tag">管理員</span>':''}<span class="tag ${u.active&&wait?'y':''}">${!u.active?'已停用':wait?'等待設定密碼':'使用中'}</span><p>${esc(u.account)}・${esc(u.team)}</p></div><p>${live?`設定連結 ${dt(u.inviteUntil)}到期`:wait&&u.active?'設定連結已過期':u.lastLogin?`最近登入 ${dt(u.lastLogin)}`:''}</p>${u.id===me.id?'':`<div class="row">${u.active?`<button data-act="relink" data-id="${id}" data-k="r${id}">${wait?'重新產生連結':'重設密碼'}</button>`:''}<button data-act="toggle" data-id="${id}" data-k="t${id}">${u.active?'停用':'重新啟用'}</button></div>`}</li>`}).join(''));
};
const lgRows=()=>{const s=$('lg-st').value,t=$('lg-ty').value,m=$('lg-mo').value;return ledger().filter(e=>(!s||e.sid===s)&&(!t||e.type===t)&&(!m||String(e.date).startsWith(m)))};
const age=b=>{if(!/^\d{4}-/.test(b||''))return '';const n=new Date(),d=new Date(b+'T00:00');let y=n.getFullYear()-d.getFullYear();if(n<new Date(n.getFullYear(),d.getMonth(),d.getDate()))y--;return y>=0?`${y} 歲（${b.replaceAll('-','/')}）`:''};
const picked=()=>drafts[att.course+'_'+att.date]||new Set(S().sessions[att.course+'_'+att.date]?.studentIds||[]);
let busy=false, users=null;
function render(){
  $('team').textContent=cfg().team||'足球課管理';
const test=COLS.some(c=>list(c).some(d=>d.test)), n=status==='off'&&view!=='overview'?'目前連不上系統，無法存檔。':test?'目前有虛構的測試資料':'';
  $('note').hidden=!n||view==='account'; $('noteT').textContent=n; $('noteB').hidden=!(test&&ready()); $('noteB').textContent='清除測試資料';
  for(const v of VIEWS)$('v-'+v).hidden=v!==view;
  document.querySelectorAll('nav a').forEach(a=>a.hash==='#'+view?a.setAttribute('aria-current','page'):a.removeAttribute('aria-current'));
  R[view]();
}
function route(){ const h=location.hash.slice(1); if(h.startsWith('join-'))return boot(); const v=VIEWS.includes(h)?h:'overview'; if(v!==view){view=v;scrollTo(0,0);if(v==='account')loadUsers()} render() }
function go(v){ if(location.hash==='#'+v)route(); else location.hash=v }
let tt; function toast(t,undo){ $('toastT').textContent=t; $('toastB').hidden=!undo; $('toastB').onclick=()=>{$('toast').hidden=true;undo()}; $('toast').hidden=false; clearTimeout(tt); tt=setTimeout(()=>$('toast').hidden=true,undo?8000:4500) }

/* ---------- 表單 ---------- */
const studentOpts=cur=>list('students').filter(s=>s.active!==false||s.id===cur).sort(byName).map(s=>[s.id,sName(s)]);
const lastPlan=sid=>{const p=calc()[sid]?.plan;return p&&S().plans[p.planId]?p.planId:list('plans').sort((a,b)=>a.lessons-b.lessons)[0]?.id||''};
const F={
 course:{col:'courses',t:'課程',fields:()=>[['name','課程名稱',{req:1,len:60,ph:'例如：週二班'}],['weekday','每週幾上課',{half:1,opts:[1,2,3,4,5,6,0].map(i=>[i,'週'+WD[i]])}],['place','地點',{half:1,len:200}],['start','開始時間',{type:'time',half:1}],['end','結束時間',{type:'time',half:1}],['note','備註',{len:500}],['active','狀態',{opts:[['1','開課中'],['0','已停開']]}]],
  def:()=>({weekday:2,active:'1'}),load:d=>({...d,active:d.active===false?'0':'1'}),out:v=>({...v,weekday:int(v.weekday),active:v.active!=='0'}),
  check:v=>v.start&&v.end&&v.end<=v.start&&['end','結束時間要晚於開始時間。'],
  lock:id=>list('sessions').some(s=>s.courseId===id)&&'這門課已有上課紀錄，不能刪除，可以把狀態改成「已停開」。'},
 student:{col:'students',t:'學員',fields:()=>[['name','小朋友姓名',{req:1,half:1,len:60}],['birth','生日',{type:'date',half:1}],['school','學校／年級',{half:1,len:200}],['active','狀態',{half:1,opts:[['1','上課中'],['0','已停課']]}],['note','備註',{len:500,ph:'例如：過敏、慣用腳、球衣尺寸'}],['#','家長資料'],['parentId','家長',{opts:[['','新增家長'],...parents().map(p=>[p.id,`${p.name||'未填姓名'}（${p.kids.join('、')}的家長）`])],hint:'兄弟姊妹可以選同一位家長，修改時會一起更新。'}],['parentName','家長姓名／稱呼',{half:1,len:60,ph:'例如：王媽媽'}],['parentRel','關係',{half:1,len:20,ph:'例如：母親'}],['parentPhone','電話',{type:'tel',half:1,len:40}],['parentLine','LINE 名稱或 ID',{half:1,len:60}],['parentEmail','Email',{type:'email',len:120}]],
  def:()=>({active:'1'}),load:d=>({...d,active:d.active===false?'0':'1'}),out:v=>({...v,active:v.active!=='0'}),
  check:v=>v.birth&&(v.birth>today()||v.birth<'1900-01-01')&&['birth','生日不正確，不能在未來。']
   ||v.parentPhone&&!/^(?=.*\d)[\d\s()+#-]*$/.test(v.parentPhone)&&['parentPhone','電話只能有數字、空格和 - + ( ) #。']
   ||v.parentEmail&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.parentEmail)&&['parentEmail','Email 格式不正確，例如 name@example.com。'],
  lock:id=>(list('payments').some(p=>p.studentId===id)||list('sessions').some(s=>(s.studentIds||[]).includes(id)))&&'這位學員已有繳費或上課紀錄，不能刪除，可以把狀態改成「已停課」。'},
 plan:{col:'plans',t:'購買方案',fields:()=>[['name','方案名稱',{req:1,len:60,ph:'例如：10 堂方案'}],['lessons','堂數',{type:'number',min:1,max:1000,req:1,half:1}],['price','價錢（NT$）',{type:'number',min:0,max:10000000,req:1,half:1}]],def:()=>({}),out:v=>({...v,lessons:int(v.lessons),price:int(v.price)}),foot:'修改方案不會影響已經記錄的繳費。'},
 payment:{col:'payments',t:'繳費',fields:d=>[['studentId','學員',{req:1,opts:[['','請選擇'],...studentOpts(d.studentId)]}],['planId','購買方案',{opts:[...list('plans').sort((a,b)=>a.lessons-b.lessons).map(p=>[p.id,`${p.name}（${planTxt(p)}）`]),['','自訂堂數與金額']]}],['lessons','購買堂數',{type:'number',min:1,max:1000,req:1,half:1}],['amount','金額（NT$）',{type:'number',min:0,max:10000000,req:1,half:1}],['date','繳費日期',{type:'date',req:1,half:1}],['method','付款方式',{half:1,opts:['現金','轉帳','LINE Pay','其他'].map(x=>[x,x])}],['note','備註',{len:500}]],
  def:sid=>({studentId:sid||'',planId:lastPlan(sid),date:today(),method:'現金',...fill(lastPlan(sid))}),load:d=>({...d,planId:S().plans[d.planId]?d.planId:''}),
  out:(v,old)=>({...v,kind:'pay',lessons:int(v.lessons),amount:int(v.amount),planName:old?.planName&&v.planId===form.plan0?old.planName:S().plans[v.planId]?.name||'自訂'}),done:v=>`已記錄，${S().students[v.studentId]?.name}增加 ${v.lessons} 堂`},
 adjust:{col:'payments',t:'堂數調整',fields:d=>[['studentId','學員',{req:1,opts:[['','請選擇'],...studentOpts(d.studentId)]}],['lessons','增減堂數',{type:'number',req:1,nz:1,min:-1000,max:1000,half:1,hint:'扣除請填負數，例如 -1'}],['date','日期',{type:'date',req:1,half:1}],['note','原因',{len:500,ph:'例如：開始使用前剩餘的堂數、補課、退費'}]],def:sid=>({studentId:sid||'',date:today()}),out:v=>({...v,kind:'adjust',lessons:int(v.lessons)})},
 cfg:{col:'settings',one:1,t:'通知設定',fields:()=>[['team','球隊或課程名稱',{len:40,ph:'足球課管理'}],['low','剩幾堂時提醒',{type:'number',min:1,max:99,req:1}],['tpl','通知訊息',{area:1,req:1,len:1000,hint:'{家長}、{學員}、{堂數}、{方案} 會自動換成每位學員的資料。'}]],def:()=>({low:1,tpl:TPL}),load:d=>({low:1,tpl:TPL,...d}),out:v=>({...v,low:Math.max(1,int(v.low))})}
};
F.coach={t:'教練',fields:()=>[['name','教練姓名',{req:1,half:1}],['account','帳號',{req:1,half:1,ph:'coach.wang 或 Email'}],['teamId','球隊',{opts:[['','建立新球隊'],...(users?.teams||[]).map(t=>[t.id,t.name+'（共用這隊的資料）'])],hint:'每個球隊的學員和紀錄各自分開。選現有球隊，就會和該隊的教練共用資料。'}],['teamName','新球隊名稱',{ph:'選擇現有球隊時不用填'}]],def:()=>({}),out:v=>v,
  async send(v){ if(!v.teamId&&!v.teamName)throw {message:'請填寫新球隊名稱。'}; const r=await api('POST','/admin/users',v); showLink(v.name,v.account,r); loadUsers() }};
function showLink(name,account,r){
  form=null; const t=`${name}您好，這是足球課管理系統的密碼設定連結：\n${location.origin}/#join-${r.token}\n您的帳號：${account.toLowerCase()}\n請在 ${fd(ymd(new Date(r.expires)))}前開啟並設定自己的密碼，連結只能使用一次。`;
  $('dlgF').innerHTML=`<h2 id="dlgT">把連結傳給${esc(name)}</h2><p>對方打開後就能設定自己的密碼，你不會知道密碼是什麼。關閉後不會再顯示這個連結，需要時可以重新產生。</p><textarea class="link" id="linkT" rows="7" readonly aria-label="要傳給教練的訊息">${esc(t)}</textarea><div class="act"><button type="button" data-act="close">關閉</button><button type="button" class="pri" data-act="copy-link">複製訊息</button></div>`;
  if(!$('dlg').open)$('dlg').showModal();
}
const parents=()=>{const m={};for(const s of list('students'))if(s.parentId)(m[s.parentId]??={id:s.parentId,name:s.parentName,kids:[],s}).kids.push(s.name);return Object.values(m).sort(byName)};
const fill=pid=>{const p=S().plans[pid];return p?{lessons:p.lessons,amount:p.price}:{}};
function openForm(kind,id,sid,vals){
  if(!ready())return toast('還沒連上資料庫，請稍候。');
  const f=F[kind]; if(f.one)id='main'; const old=f.col&&S()[f.col][id];
  if((kind==='payment'||kind==='adjust')&&!old&&!kids().length)return toast('請先新增學員。');
  const d=vals||(old?(f.load||(x=>x))(old):f.def(sid)), lock=old&&!f.one&&f.lock?.(id);
  form={kind,id:id||null,plan0:d.planId};
  $('dlgF').innerHTML=`<h2 id="dlgT">${f.one?'':old?'編輯':'新增'}${f.t}</h2>`+f.fields(d).map(([n,l,o={}])=>{ if(n==='#')return `<h3>${l}</h3>`; const v=d[n]??'',i=`id="f-${n}" name="${n}"`;
    return `<div${o.half?' class="half"':''}><label for="f-${n}">${l}</label>${o.opts?`<select ${i}>${o.opts.map(([a,b])=>`<option value="${esc(a)}"${String(a)===String(v)?' selected':''}>${esc(b)}</option>`).join('')}</select>`:o.area?`<textarea ${i} rows="5">${esc(v)}</textarea>`:`<input ${i} type="${o.type||'text'}" value="${esc(v)}" placeholder="${esc(o.ph||'')}" autocomplete="off"${o.type==='number'?' step="1" inputmode="'+(o.nz?'text':'numeric')+'"':''}>`}${o.hint?`<small>${o.hint}</small>`:''}</div>`}).join('')
    +`${lock||f.foot&&old?`<small>${lock||f.foot}</small>`:''}<p id="dlgE" role="alert" hidden></p><div class="act">${old&&!f.one&&!lock?'<button type="button" class="red" data-act="del">刪除</button>':''}<button type="button" data-act="close">取消</button><button class="pri" id="dlgS">儲存</button></div>`;
  if(!$('dlg').open)$('dlg').showModal(); $('dlg').scrollTop=0; if(!old&&!vals)$('dlgF').querySelector('input,select')?.focus({preventScroll:true});
  form.init=JSON.stringify(formVals());
}
const formVals=()=>Object.fromEntries([...$('dlgF').elements].filter(e=>e.name).map(e=>[e.name,e.value.trim()]));
// 有改過內容時，按 Esc 或「取消」要先確認
const discard=()=>form?.init==null||JSON.stringify(formVals())===form.init||confirm('有尚未儲存的內容，確定要捨棄嗎？');
$('dlg').addEventListener('cancel',e=>{ if(!discard())e.preventDefault() });
$('dlg').addEventListener('close',()=>{form=null});
// BUG-15：改了堂數或金額，和方案不同時自動切成「自訂堂數與金額」
$('dlgF').addEventListener('input',e=>{ if(form?.kind!=='payment'||!['lessons','amount'].includes(e.target.name))return; const g=n=>$('f-'+n), p=S().plans[g('planId').value];
  if(p&&(int(g('lessons').value)!==p.lessons||int(g('amount').value)!==p.price))g('planId').value='' });
$('dlgF').addEventListener('change',e=>{ if(form?.kind==='student'&&e.target.name==='parentId'){ const s=parents().find(p=>p.id===e.target.value)?.s; for(const n of['parentName','parentRel','parentPhone','parentLine','parentEmail'])$('f-'+n).value=s&&n!=='parentRel'?s[n]||'':''; if(s)$('f-parentRel').value=s.parentRel||'' }
  if(form?.kind!=='payment')return; const g=n=>$('f-'+n), p=pid=>{const x=fill(pid);if(x.lessons){g('lessons').value=x.lessons;g('amount').value=x.amount}};
  if(e.target.name==='planId')p(e.target.value); if(e.target.name==='studentId'&&!form.id){g('planId').value=lastPlan(e.target.value);p(g('planId').value)} });
const fieldError=(f,v)=>{
  for(const [n,l,o={}] of f.fields(v)){ if(n==='#')continue; const x=v[n], nv=Number(x);
    if(o.req&&x==='')return [n,`請填寫「${l}」。`];
    if(o.len&&x.length>o.len)return [n,`「${l}」太長了，最多 ${o.len} 個字，目前 ${x.length} 個字。`];
    if(o.type!=='number'||x==='')continue;
    if(!Number.isInteger(nv))return [n,`「${l}」要是整數。`];
    if(o.nz&&nv===0)return [n,`「${l}」不能是 0。`];
    if(o.min!=null&&nv<o.min||o.max!=null&&nv>o.max)return [n,`「${l}」${o.max==null?`不能小於 ${o.min}`:o.min==null?`不能大於 ${o.max}`:`要在 ${o.min} 到 ${o.max} 之間`}。`];
  }
  return f.check?.(v)||null;
};
// 欄位的錯誤直接顯示在該欄下方；伺服器的錯誤顯示在按鈕上方。兩者都會捲到看得見的位置
const formError=(m,n)=>{ const e=$('dlgE'), x=n&&$('f-'+n); e.hidden=false; e.textContent=m;
  if(x){ x.parentElement.after(e); x.focus({preventScroll:true}) } else $('dlgF').querySelector('.act').before(e);
  e.scrollIntoView({block:'nearest'}); x?.scrollIntoView({block:'nearest'}) };
$('dlgF').addEventListener('submit',async e=>{ e.preventDefault(); if(!form||$('dlgS').disabled)return; if(form.kind==='clear')return wipe(); const {kind,id}=form,f=F[kind],v=formVals();
  const bad=fieldError(f,v); if(bad)return formError(bad[1],bad[0]);
  const twin=(kind==='student'||kind==='course')&&list(f.col).find(x=>x.id!==id&&x.name===v.name);
  if(twin&&!confirm(`已經有同名的${f.t}「${v.name}」，確定還要儲存嗎？\n同名時會加上${kind==='student'?'家長姓名':'上課時間'}來區分。`))return;
  if((kind==='payment'||kind==='adjust')&&v.date>today()&&!confirm(`日期 ${fd(v.date)} 在未來，確定要儲存嗎？\n未來日期的堂數要到那天才會計入剩餘堂數。`))return;
  const old=f.col&&S()[f.col][id], out=f.out(v,old), btn=$('dlgS'); btn.disabled=true;
  try{ if(f.send)return await f.send(out); await write('set',f.col+'/'+(id||uid()),{...old,...out}); $('dlg').close(); toast(!old&&f.done?f.done(out):'已儲存') }
  catch(x){ formError(why(x)) } finally{ btn.disabled=false } });

async function wipe(){
  $('dlgS').disabled=true; $('dlgS').textContent='清除中';
  try{ await api('POST','/clear-test',{}); $('dlg').close(); reset(); await load(); toast('測試資料已清除') }
  catch(e){ expired(e); $('dlgE').hidden=false; $('dlgE').textContent=why(e); $('dlgS').textContent='確定清除'; $('dlgS').disabled=false }
}
const reset=()=>{ drafts={}; att={date:today(),course:''} };
async function loadUsers(){ if(!me?.isAdmin)return; try{ users=await api('GET','/admin/users') }catch(e){ expired(e); toast(why(e)) } if(view==='account')render() }

/* ---------- 操作 ---------- */
const cell=v=>{let s=String(v??'');if(typeof v!=='number'&&/^[=+\-@\t]/.test(s))s="'"+s;return /[",\n]/.test(s)?`"${s.replaceAll('"','""')}"`:s};
function csv(name,rows){ const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob(['\ufeff'+rows.map(r=>r.map(cell).join(',')).join('\r\n')],{type:'text/csv'})); a.download=name; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),5000) }
const A={
 form:b=>openForm(b.dataset.kind,b.dataset.id,b.dataset.sid), close:()=>{ if(discard())$('dlg').close() },
 async del(){ const {kind,id}=form, f=F[kind]; if(await remove(f.col+'/'+id,`已刪除${f.t}`))$('dlg').close() },
 reload(){ status='load'; render(); load() },
 async seed(b){ b.disabled=true; b.textContent='載入中'; try{ await api('POST','/import',sample()); reset(); await load(); toast('測試資料已載入，測完可以一次清除') }catch(e){ expired(e); toast(why(e)); b.disabled=false; b.textContent='載入測試資料' } },
 async logout(){ try{ await api('POST','/logout',{}) }catch(e){ return toast(why(e)) } leave(); boot() },
 async 'copy-link'(){ const t=$('linkT'); try{ await navigator.clipboard.writeText(t.value); toast('已複製，可以貼給教練') }catch{ t.select(); toast('無法自動複製，文字已選取，請手動複製。') } },
 async relink(b){ const u=users.users.find(x=>x.id===b.dataset.id); b.disabled=true; try{ showLink(u.name,u.account,await api('POST',`/admin/users/${u.id}/invite`,{})) }catch(e){ expired(e); toast(why(e)) } loadUsers() },
 async toggle(b){ const u=users.users.find(x=>x.id===b.dataset.id); b.disabled=true; try{ await api('POST',`/admin/users/${u.id}/active`,{active:!u.active}); toast(u.active?`已停用${u.name}的帳號，資料仍保留`:`已重新啟用${u.name}的帳號`) }catch(e){ expired(e); toast(why(e)) } loadUsers() },
 clear(){ if(!ready())return; const n=c=>list(c).filter(d=>d.test).length; form={kind:'clear'};
  $('dlgF').innerHTML=`<h2 id="dlgT">清除測試資料</h2><p>會刪除 ${n('students')} 位測試學員、${n('courses')} 個測試課程、${n('plans')} 個測試方案，以及測試學員的所有繳費與上課紀錄。用測試資料改成的內容也會一起刪除。</p><p>你自己新增的資料會保留。刪除後無法復原。</p><p id="dlgE" role="alert" hidden></p><div class="act"><button type="button" data-act="close">取消</button><button class="pri" id="dlgS">確定清除</button></div>`; $('dlg').showModal() },
 'to-ledger'(b){ $('lg-st').dataset.v=b.dataset.id; $('lg-ty').value=''; $('lg-mo').value=''; lgN=150; go('ledger') },
 async copy(b){ const s=S().students[b.dataset.id], t=message(s,calc()[b.dataset.id]); try{ await navigator.clipboard.writeText(t); toast(`訊息已複製，可以貼給${s.parentName||'家長'}`) }catch{ toast('無法自動複製，請直接選取卡片上的文字。') } },
 notice(b){ const id=b.dataset.id,k=calc()[id]; save('update','students/'+id,{notice:{date:today(),paid:k.paid,left:k.left}},'已標記為通知過') },
 unnotice:b=>save('update','students/'+b.dataset.id,{notice:null}),
 'att-course'(b){ att.course=b.dataset.id; render() },
 'att-kid'(b){ const k=att.course+'_'+att.date,s=new Set(picked()),i=b.dataset.id; s.has(i)?s.delete(i):s.add(i); drafts[k]=s; render() },
 'att-clear'(){ drafts[att.course+'_'+att.date]=new Set(); render() },
 'att-last'(){ const p=list('sessions').filter(s=>s.courseId===att.course&&s.date<att.date).sort((a,b)=>a.date<b.date?1:-1)[0]; if(!p)return toast('這門課還沒有更早的上課紀錄。'); drafts[att.course+'_'+att.date]=new Set((p.studentIds||[]).filter(i=>S().students[i]&&S().students[i].active!==false)); render(); toast(`已帶入 ${fd(p.date)} 的名單`) },
 async 'att-save'(){ const k=att.course+'_'+att.date, old=S().sessions[k], ids=[...picked()].filter(i=>S().students[i]); if(busy)return; if(!ids.length)return old?A['att-del']():0;
   if(att.date>today()&&!confirm(`上課日期 ${fd(att.date)} 在未來，確定要儲存嗎？\n未來日期的上課要到那天才會扣堂。`))return;
   busy=true; render();
   const ok=await save('set','sessions/'+k,{...old,courseId:att.course,date:att.date,studentIds:ids}); busy=false; if(ok)delete drafts[k]; render();
   if(ok){ const m=calc(),w=ids.filter(i=>m[i]&&m[i].lv==='y').length; toast(`已記錄 ${ids.length} 位上課`+(w?`，其中 ${w} 位剩 ${low()} 堂${low()>1?'以下':''}`:'')) } },
 async 'att-del'(){ const k=att.course+'_'+att.date; if(await remove('sessions/'+k,'已刪除這次上課，堂數已加回')){delete drafts[k];render()} },
 'att-open'(b){ const s=S().sessions[b.dataset.id]; att={date:s.date,course:s.courseId}; render(); scrollTo(0,0) },
 'att-go'(b){ att={date:today(),course:b.dataset.id}; go('attendance') },
 'st-f'(b){ stF=b.dataset.v; render() }, 'lg-more'(){ lgN+=200; render() },
 'csv-students'(){ const m=calc(); csv(`學員清單-${today()}.csv`,[['姓名','生日','學校','狀態','家長','關係','電話','LINE','Email','購買堂數','已上堂數','剩餘堂數','備註'],...list('students').sort(byName).map(s=>[s.name,s.birth,s.school,s.active===false?'已停課':'上課中',s.parentName,s.parentRel,s.parentPhone,s.parentLine,s.parentEmail,m[s.id].paid,m[s.id].used,m[s.id].left,s.note])]) },
 'csv-ledger':()=>csv(`繳費與扣堂明細-${today()}.csv`,[['日期','學員','項目','說明','堂數','金額','剩餘'],...lgRows().map(e=>[e.date,S().students[e.sid]?.name||'',e.label,e.more,e.n,e.amt??'',e.bal])])
};
document.addEventListener('click',e=>{ const b=e.target.closest('[data-act]'); if(b)A[b.dataset.act]?.(b) });
$('att-date').addEventListener('change',e=>{ if(!e.target.value)return void(e.target.value=att.date); att.date=e.target.value; const d=wd(att.date); if(S().courses[att.course]?.weekday!==d){const c=list('courses').filter(c=>c.active!==false&&c.weekday===d).sort(byDay)[0]; if(c)att.course=c.id} render() });
for(const i of['att-q','st-q'])$(i).addEventListener('input',render);
$('lg-st').addEventListener('change',e=>{e.target.dataset.v=e.target.value;lgN=150;render()}); for(const i of['lg-ty','lg-mo'])$(i).addEventListener('change',()=>{lgN=150;render()});
addEventListener('hashchange',route);

/* ---------- 測試資料（虛構） ---------- */
function sample(){
  const D=empty(), ago=n=>{const d=new Date();d.setHours(0,0,0,0);d.setDate(d.getDate()-n);return d}, active=true;
  D.courses={tue:{name:'週二班',weekday:2,start:'18:30',end:'20:00',place:'A 場',active},thu:{name:'週四班',weekday:4,start:'18:30',end:'20:00',place:'A 場',active},sat:{name:'週六班',weekday:6,start:'09:00',end:'10:30',place:'B 場',active}};
  D.plans={p10:{name:'10 堂方案',lessons:10,price:4500},p20:{name:'20 堂方案',lessons:20,price:8400}};
  const N='陳柏宇 林子晴 王冠廷 張宥安 李品妍 黃承恩 吳語彤 劉宇翔 蔡沛恩 楊承翰 許芷瑄 鄭凱文 謝昀蓁 洪浩宇'.split(' '), left=[1,6,3,0,8,1,5,12,2,-1,9,4,7,0];
  const packs=N.map((_,i)=>i===13?[]:i===7?['p20']:i===1||i===5?['p10','p10']:['p10']), mine=N.map(()=>[]), Y=new Date().getFullYear();
  N.forEach((n,i)=>D.students['s'+i]={name:n,birth:`${Y-11+i%5}-${pad(i%8+1)}-${pad(i*2+1)}`,school:`國小${'六五四三二'[i%5]}年級`,active,parentName:n[0]+(i%2?'爸爸':'媽媽'),parentRel:i%2?'父親':'母親',parentPhone:`0900-555-1${pad(i+1)}`});
  const need=packs.map((p,i)=>p.length?p.reduce((t,k)=>t+D.plans[k].lessons,0)-left[i]:0);
  for(let d=1;d<200&&need.some(Boolean);d++){ const x=ago(d),c={2:'tue',4:'thu',6:'sat'}[x.getDay()]; if(!c)continue; const ids=[]; need.forEach((n,i)=>{ if(n&&(i*3+d)%5<3){need[i]--;ids.push('s'+i);mine[i].unshift(ymd(x))} }); if(ids.length)D.sessions[c+'_'+ymd(x)]={courseId:c,date:ymd(x),studentIds:ids} }
  packs.forEach((ps,i)=>ps.forEach((k,j)=>{ const q=D.plans[k], f=new Date(mine[i][0]+'T00:00'); f.setDate(f.getDate()-1-i%3); D.payments[`y${i}_${j}`]={kind:'pay',studentId:'s'+i,planId:k,planName:q.name,lessons:q.lessons,amount:q.price,date:j?mine[i][9]:ymd(f),method:i%3?'轉帳':'現金'} }));
  for(const c of COLS)for(const k in D[c])D[c][k].test=true;
  delete D.settings; return D;
}

/* ---------- 變更密碼 ---------- */
$('pwF').addEventListener('submit',async e=>{ e.preventDefault(); const b=$('pw-save'), cur=$('pw-current').value, next=$('pw-next').value, err=m=>{$('pw-err').hidden=!m;$('pw-err').textContent=m}; if(b.disabled)return;
  const m=!cur?'請輸入目前的密碼。':badPassword(next,$('pw-again').value,me.account); err(m); if(m)return; b.disabled=true; b.textContent='請稍候';
  try{ await api('POST','/password',{current:await derive(me.account,cur),next:await derive(me.account,next)}); e.target.reset(); toast('密碼已更新，其他裝置已登出') }catch(x){ expired(x); err(why(x)) }
  b.disabled=false; b.textContent='更新密碼' });

/* ---------- 啟動與登入 ---------- */
function leave(){ me=null; users=null; status='load'; Object.assign(real,empty()); reset(); if($('dlg').open)$('dlg').close() }
function enter(u){ me=u; $('gate').hidden=true; $('app').hidden=false; route(); return load() }
let waiting=false;
async function relogin(){ // 登入過期：重新登入後，還沒儲存的點名仍然保留
  if(waiting)return; waiting=true; const was=me; if($('dlg').open)$('dlg').close();
  await gate('login',{},'登入已過期，請重新登入。'); waiting=false;
  const {user}=await api('GET','/me'); if(user?.id!==was.id)leave(); enter(user);
}
async function boot(){
  const t=/^#join-([0-9a-f]{64})$/.exec(location.hash)?.[1];
  if(location.hash.startsWith('#join-')){
    try{ if(!t)throw {status:404,message:'這個連結不完整，請確認整段網址都有複製到。'}; await gate('join',{...await api('POST','/invite/check',{token:t}),token:t}) }
    catch(e){ await gate(e.status?'dead':'off',e); if(!e.status)return boot() }
    leave(); history.replaceState(null,'',location.pathname);
  }
  for(;;){
    let r; try{ r=await api('GET','/me') }catch(e){ await gate('off',e); continue }
    if(r.user)return enter(r.user);
    await gate('login');
  }
}
// 換裝置或切回分頁時，更新成最新資料
document.addEventListener('visibilitychange',()=>{ if(!document.hidden&&me&&!waiting&&!$('dlg').open&&Date.now()-loaded>60000)load() });
boot();

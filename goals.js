"use strict";
(() => {
  const D=[1000,500,200,100,50,20,10,5,1], $=id=>document.getElementById(id);
  const S=globalThis.WalletStorage, W=globalThis.WalletDomain;
  let goals=[],parts=[],summaries=[],states=new Map(),editing=null,active=null;
  const esc=v=>W.escapeHTML(String(v??"")), today=()=>W.localDateString(new Date());
  const money=c=>W.formatMoney((Number(c)||0)/100);
  const cents=v=>{const n=Number(v);if(!Number.isFinite(n)||n<=0)throw Error("Enter an amount greater than zero.");const c=Math.round(n*100);if(Math.abs(n*100-c)>.00001)throw Error("Use no more than two decimal places.");return c;};
  const id=()=>"goal-"+(globalThis.crypto?.randomUUID?.()||Date.now()+"-"+Math.random().toString(36).slice(2));
  const activeParts=()=>parts.filter(p=>!p.isRetired), part=a=>parts.find(p=>p.account===a);
  const dateText=v=>new Intl.DateTimeFormat("en-PH",{weekday:"short",month:"short",day:"numeric",year:"numeric"}).format(new Date(v+"T12:00:00"));
  function entryCents(e){return Math.round((e.counts||[]).reduce((s,n,i)=>s+Number(n||0)*D[i]*100,0)+Number(e.digital||0)*100);}
  async function refresh(){
    const values=await Promise.all([S.getMeta("savingsGoals"),S.getPartitions(),S.getAccountSummaries()]);
    goals=Array.isArray(values[0])?values[0]:[];parts=values[1]||[];summaries=values[2]||[];
    const rows=await Promise.all(goals.map(async g=>{
      const txs=await S.getGoalTransactions(g.id);let saved=0;const paid=new Set();
      txs.forEach(tx=>{const n=(tx.entries||[]).reduce((s,e)=>s+(e.account===g.savingsPartition?Math.max(0,entryCents(e)):0),0);if(n>0){saved+=n;(tx.goalOccurrenceKeys||[]).forEach(k=>paid.add(k));}});
      const dates=W.goalOccurrenceDates(g.createdDate,g.targetDate,g.schedule||{frequency:"none"});
      return [g.id,{saved,paid,plan:W.calculateGoalRecovery(g.targetCents,saved,dates,paid,today(),g.preferredCents||0)}];
    }));
    states=new Map(rows);render();
  }
  function scheduleText(g){const s=g.schedule||{};if(s.frequency==="daily")return "Daily";if(s.frequency==="weekly")return "Every "+["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"][Number(s.weekday)||0];if(s.frequency==="monthly")return "Monthly · day "+(s.monthDay||1)+" (last day in shorter months)";return "No recurring top-up";}
  function render(){
    const list=$("goalList");if(list){if(!goals.length)list.innerHTML='<div class="empty-state">No goals yet. Set a target and a date to start saving.</div>';else list.innerHTML=goals.map(g=>{
      const s=states.get(g.id);if(!s)return "";const p=Math.min(100,Math.round(s.saved/g.targetCents*100)),dest=part(g.savingsPartition),status=g.paused?"Paused":(s.saved>=g.targetCents?"Complete":((g.schedule||{}).frequency==="none"?"Manual goal":(s.plan.dueDates.length?"Top-up due":(s.plan.onTrack?"On track":"Needs attention"))));
      return '<article class="goal-card"><div class="goal-card-heading"><div><h2>'+esc(g.name)+'</h2><p class="goal-card-meta">'+status+' · '+dateText(g.targetDate)+'</p></div><strong>'+money(s.saved)+'</strong></div><div class="goal-progress-track" role="progressbar" aria-label="'+esc(g.name)+' progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="'+p+'"><span style="width:'+p+'%"></span></div><div class="goal-card-stats"><span>'+money(Math.max(0,g.targetCents-s.saved))+' left of '+money(g.targetCents)+'</span><span>'+p+'%</span></div><p class="goal-card-meta">'+(s.plan.nextDueDate?"Next top-up "+dateText(s.plan.nextDueDate):scheduleText(g))+' · '+esc(dest?dest.displayName:"Partition unavailable")+'</p>'+(s.plan.dueDates.length?'<p class="goal-due-note">'+s.plan.dueDates.length+' missed top-up(s)</p>':"")+'<div class="goal-card-actions"><button type="button" class="primary-button" data-goal-action="contribute" data-goal-id="'+esc(g.id)+'">Add to goal</button><button type="button" class="secondary-button" data-goal-action="edit" data-goal-id="'+esc(g.id)+'">Edit</button><button type="button" class="text-button" data-goal-action="pause" data-goal-id="'+esc(g.id)+'">'+(g.paused?"Resume":"Pause")+'</button><button type="button" class="text-button" data-goal-action="delete" data-goal-id="'+esc(g.id)+'">Delete</button></div></article>';
    }).join("");}
    renderReminder();populateParts();
    if($("goalFormDetails")&&!goals.length&&!editing)$("goalFormDetails").open=true;
  }
  function renderReminder(){
    const b=$("goalReminder"),clock=new Date().toTimeString().slice(0,5);if(!b)return;
    const due=goals.map(g=>({g,s:states.get(g.id)})).filter(x=>x.s&&!x.g.paused&&!x.g.completed&&x.s.saved<x.g.targetCents&&x.s.plan.dueDates.length&&clock>=(x.g.reminderTime||"09:00")).sort((a,c)=>a.s.plan.dueDates[0].localeCompare(c.s.plan.dueDates[0]));
    if(!due.length){b.hidden=true;b.innerHTML="";return;}
    const g=due[0].g,s=due[0].s,n=s.plan.dueDates.length;
    b.hidden=false;const recovery=s.plan.futureDates.length?" Catch up with "+money(s.plan.catchUpCents)+" now, or spread it at "+money(s.plan.spreadCents)+" per remaining top-up.":" No future top-up dates remain; catch up with "+money(s.plan.catchUpCents)+" now.";b.innerHTML='<div class="goal-reminder-copy"><p class="eyebrow">GOAL TOP-UP</p><h2>'+esc(g.name)+'</h2><p>'+(n>1?n+" top-ups are due.":"Your scheduled top-up is due.")+recovery+'</p></div><button type="button" class="primary-button" data-goal-action="remind" data-goal-id="'+esc(g.id)+'">Add to goal</button>';
  }
  function populateParts(selected){const el=$("goalSavingsPartition");if(!el)return;const v=selected||el.value;el.innerHTML=activeParts().map(p=>'<option value="'+esc(p.account)+'">'+esc(p.displayName)+'</option>').join("");if(v&&activeParts().some(p=>p.account===v))el.value=v;if(!el.options.length)el.innerHTML='<option value="">Create a partition first</option>';}
  function scheduleFields(){const f=$("goalFrequency").value;$("goalWeekdayWrap").hidden=f!=="weekly";$("goalMonthDayWrap").hidden=f!=="monthly";$("goalMonthRule").hidden=f!=="monthly";}
  function resetForm(){editing=null;$("goalForm").reset();$("goalSavingsPartition").disabled=false;$("goalReminderTime").value="09:00";$("goalFrequency").value="none";$("goalTargetDate").min=today();$("goalFormError").textContent="";$("saveGoalButton").textContent="Create goal";$("cancelGoalEdit").hidden=true;$("goalFormSummary").textContent="Create a goal";populateParts();scheduleFields();}
  function editGoal(g){const s=states.get(g.id);editing=g.id;$("goalFormDetails").open=true;$("goalName").value=g.name;$("goalTargetAmount").value=(g.targetCents/100).toFixed(2);$("goalTargetDate").value=g.targetDate;$("goalTargetDate").min=today();populateParts(g.savingsPartition);$("goalSavingsPartition").disabled=!!(s&&s.saved>0);$("goalFrequency").value=(g.schedule||{}).frequency||"none";$("goalWeekday").value=String((g.schedule||{}).weekday??1);$("goalMonthDay").value=String((g.schedule||{}).monthDay??1);$("goalPreferredAmount").value=g.preferredCents?(g.preferredCents/100).toFixed(2):"";$("goalReminderTime").value=g.reminderTime||"09:00";$("saveGoalButton").textContent="Save changes";$("cancelGoalEdit").hidden=false;$("goalFormSummary").textContent="Edit goal";scheduleFields();$("goalName").focus();}
  async function saveGoal(e){e.preventDefault();const error=$("goalFormError");error.textContent="";try{
    const name=$("goalName").value.trim(),target=cents($("goalTargetAmount").value),date=$("goalTargetDate").value;if(!name)throw Error("Enter a name for this goal.");if(!date||date<today())throw Error("Choose today or a future target date.");W.goalOccurrenceDates(today(),date,{frequency:"none"});
    const old=goals.find(g=>g.id===editing),account=old?old.savingsPartition:$("goalSavingsPartition").value;if(!part(account)||part(account).isRetired)throw Error("Choose an active savings partition.");
    const frequency=$("goalFrequency").value,schedule={frequency};if(frequency==="weekly")schedule.weekday=Number($("goalWeekday").value);if(frequency==="monthly")schedule.monthDay=Number($("goalMonthDay").value);
    const preferred=$("goalPreferredAmount").value.trim()?cents($("goalPreferredAmount").value):0;
    const record={...(old||{}),id:old?old.id:id(),name,targetCents:target,targetDate:date,savingsPartition:account,schedule,preferredCents:preferred,reminderTime:$("goalReminderTime").value||"09:00",createdDate:old?old.createdDate:today(),updatedAt:new Date().toISOString(),paused:old?old.paused:false,completed:false};
    await S.setMeta("savingsGoals",old?goals.map(g=>g.id===old.id?record:g):goals.concat(record));resetForm();$("goalFormDetails").open=false;await refresh();
  }catch(err){error.textContent=err.message||"Could not save this goal.";}}
  function modes(src,dst){const a=[];if(src.type!=="physical"&&dst.type!=="physical")a.push("digital");if(src.type!=="digital"&&dst.type!=="digital")a.push("cash");return a;}
  function cashCounts(value){let pesos=Math.ceil(value/100);return D.map(d=>{const n=Math.floor(pesos/d);pesos-=n*d;return n;});}
  function drawCash(counts){$("goalDenominationInputs").innerHTML=D.map((d,i)=>'<label><span>₱'+d.toLocaleString("en-PH")+'</span><input type="number" min="0" step="1" inputmode="numeric" data-goal-denomination="'+i+'" value="'+(counts[i]||0)+'" aria-label="'+d+' peso notes or coins"></label>').join("");cashTotal();}
  function readCash(){return Array.from($("goalDenominationInputs").querySelectorAll("[data-goal-denomination]")).map(x=>{const n=Number(x.value||0);if(!Number.isSafeInteger(n)||n<0)throw Error("Cash counts must be whole, non-negative numbers.");return n;});}
  function cashTotal(){if(!$("goalCashAmount"))return;const a=Array.from($("goalDenominationInputs").querySelectorAll("[data-goal-denomination]")).map(x=>Number(x.value||0));$("goalCashAmount").textContent="Cash top-up · "+money(a.reduce((s,n,i)=>s+n*D[i]*100,0));}
  function syncMode(){const g=goals.find(x=>x.id===active),src=part($("goalContributionSource").value),dst=g&&part(g.savingsPartition),opts=src&&dst?modes(src,dst):[],el=$("goalContributionMode");const current=el.value;el.innerHTML=opts.map(x=>'<option value="'+x+'">'+(x==="cash"?"Cash denominations":"Digital balance")+'</option>').join("");if(!opts.length)$("goalContributionError").textContent="Choose a source partition compatible with this savings partition.";$("goalContributionModeWrap").hidden=opts.length<=1;el.value=opts.includes(current)?current:(opts[0]||"");const cash=el.value==="cash";$("goalCashFields").hidden=!cash;$("goalContributionAmountWrap").hidden=cash;if(cash){const p=states.get(active).plan,n=$("goalContributionStrategy").value==="spread"?p.spreadCents:p.catchUpCents;drawCash(cashCounts(Math.max(100,n||p.perOccurrenceCents||100)));}}
  function suggest(){const s=states.get(active);if(!s)return;const n=$("goalContributionStrategy").value==="spread"?s.plan.spreadCents:(s.plan.catchUpCents||s.plan.perOccurrenceCents);if($("goalContributionMode").value==="cash")drawCash(cashCounts(Math.max(100,n)));else $("goalContributionAmount").value=(Math.max(1,n)/100).toFixed(2);$("goalContributionSummary").textContent=s.plan.dueDates.length>1?"Missed "+s.plan.dueDates.length+" top-ups. Catch up "+money(s.plan.catchUpCents)+" or spread "+money(s.plan.remainingCents)+" across "+s.plan.futureDates.length+" future top-ups.":"Suggested top-up: "+money(n)+". Saved so far: "+money(s.saved)+".";}
  function openContribution(gid){const g=goals.find(x=>x.id===gid),s=states.get(gid);if(!g||!s)return;const dst=part(g.savingsPartition);if(!dst||dst.isRetired){alert("This goal's savings partition is unavailable. Edit the goal and choose an active partition.");return;}active=gid;$("goalContributionTitle").textContent="Add to "+g.name;const sources=activeParts().filter(p=>p.account!==g.savingsPartition);if(!sources.length){alert("Create another partition to transfer savings into this goal.");return;}$("goalContributionSource").innerHTML=sources.map(p=>'<option value="'+esc(p.account)+'">'+esc(p.displayName)+'</option>').join("");$("goalContributionStrategyWrap").hidden=!s.plan.dueDates.length;const spreadOption=$("goalContributionStrategy").querySelector('option[value="spread"]');spreadOption.disabled=s.plan.futureDates.length===0;$("goalContributionStrategy").value="catchup";$("goalContributionError").textContent="";syncMode();suggest();$("goalContributionDialog").showModal();}
  async function saveContribution(e){e.preventDefault();const error=$("goalContributionError");error.textContent="";try{
    const g=goals.find(x=>x.id===active),s=states.get(active),src=part($("goalContributionSource").value),dst=g&&part(g.savingsPartition);if(!g||!s||!src||!dst||src.account===dst.account)throw Error("Choose different source and savings partitions.");
    const summary=summaries.find(x=>x.account===src.account),mode=$("goalContributionMode").value;let counts=Array(9).fill(0),digital=0,total=0;
    if(mode==="cash"){counts=readCash();total=counts.reduce((a,n,i)=>a+n*D[i]*100,0);if(total<=0)throw Error("Enter at least one cash denomination.");if(counts.some((n,i)=>n>Number(summary?.counts?.[i]||0)))throw Error("The source partition does not have enough of those denominations.");}
    else if(mode==="digital"){total=cents($("goalContributionAmount").value);if(total>Number(summary?.digitalCents||0))throw Error("The source partition does not have enough digital balance.");digital=total/100;}
    else throw Error("Choose a supported contribution type.");
    const from={account:src.account,displayName:src.displayName,counts:counts.map(n=>-n),digital:-digital},to={account:dst.account,displayName:dst.displayName,counts:counts.slice(),digital:digital};
    W.validateMovementType(src.type,from);W.validateMovementType(dst.type,to);
    const keys=$("goalContributionStrategy").value==="catchup"&&s.plan.dueDates.length&&total>=s.plan.catchUpCents?s.plan.dueDates:[s.plan.dueDates[0]||s.plan.futureDates[0]].filter(Boolean);
    const tx=W.createTransactionRecord(id(),today(),"Goal top-up: "+g.name,[from,to],new Date().toISOString(),D);tx.goalId=g.id;tx.goalOccurrenceKeys=keys;tx.goalContributionAmountCents=total;
    await S.saveTransaction(tx);$("goalContributionDialog").close();setTimeout(()=>location.reload(),150);
  }catch(err){error.textContent=err.message||"Could not save this contribution.";}}
  async function action(e){const b=e.target.closest("[data-goal-action]");if(!b)return;const g=goals.find(x=>x.id===b.dataset.goalId);if(!g)return;switch(b.dataset.goalAction){
    case "contribute":case "remind":openContribution(g.id);break;
    case "edit":editGoal(g);break;
    case "pause":await S.setMeta("savingsGoals",goals.map(x=>x.id===g.id?{...x,paused:!x.paused,updatedAt:new Date().toISOString()}:x));await refresh();break;
    case "delete":if(confirm("Delete this goal? Its recorded transfers will remain in transaction history.")){await S.setMeta("savingsGoals",goals.filter(x=>x.id!==g.id));if(editing===g.id)resetForm();await refresh();}break;
  }}
  function events(){
    $("goalForm").addEventListener("submit",saveGoal);$("goalFrequency").addEventListener("change",scheduleFields);
    $("newGoalButton").addEventListener("click",()=>{resetForm();$("goalFormDetails").open=true;$("goalName").focus();});
    $("cancelGoalEdit").addEventListener("click",resetForm);$("goalList").addEventListener("click",action);$("goalReminder").addEventListener("click",action);
    $("goalContributionForm").addEventListener("submit",saveContribution);
    $("goalContributionSource").addEventListener("change",()=>{syncMode();suggest();});
    $("goalContributionMode").addEventListener("change",()=>{syncMode();suggest();});
    $("goalContributionStrategy").addEventListener("change",suggest);$("goalDenominationInputs").addEventListener("input",cashTotal);
    $("cancelGoalContribution").addEventListener("click",()=>$("goalContributionDialog").close());
    document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh().catch(()=>{});});setInterval(renderReminder,60000);
  }
  async function boot(n=0){try{await S.getMeta("savingsGoals");populateParts();resetForm();events();await refresh();}catch(e){if(n<60)setTimeout(()=>boot(n+1),100);}}
  if(S&&W&&$("goalReminder")){if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",()=>boot(),{once:true});else boot();}
})();
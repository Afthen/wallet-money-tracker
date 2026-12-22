"use strict";
(() => {
  const D=[1000,500,200,100,50,20,10,5,1], $=id=>document.getElementById(id);
  const S=globalThis.WalletStorage, W=globalThis.WalletDomain;
  let goals=[],parts=[],summaries=[],states=new Map(),editing=null,active=null;
  let readyResolve;const ready=new Promise(resolve=>{readyResolve=resolve;});globalThis.WalletGoalsReady=ready;
  const esc=v=>W.escapeHTML(String(v??"")), today=()=>W.localDateString(new Date());
  const money=c=>W.formatMoney((Number(c)||0)/100);
  const cents=v=>{const n=Number(v);if(!Number.isFinite(n)||n<=0)throw Error("Enter an amount greater than zero.");const c=Math.round(n*100);if(Math.abs(n*100-c)>.00001)throw Error("Use no more than two decimal places.");return c;};
  const id=()=>"tx-"+(globalThis.crypto?.randomUUID?.()||Date.now()+"-"+Math.random().toString(36).slice(2));
  const activeParts=()=>parts.filter(p=>!p.isRetired), part=a=>parts.find(p=>p.account===a);
  const dateText=v=>new Intl.DateTimeFormat("en-PH",{weekday:"short",month:"short",day:"numeric",year:"numeric"}).format(new Date(v+"T12:00:00"));
  function entryCents(e){return Math.round((e.counts||[]).reduce((s,n,i)=>s+Number(n||0)*D[i]*100,0)+Number(e.digital||0)*100);}
  async function refresh(){
    const values=await Promise.all([S.getPartitions(),S.getAccountSummaries()]);
    parts=values[0]||[];summaries=values[1]||[];
    goals=parts.filter(p=>p.goal).map(p=>({...p.goal,id:p.account,name:p.displayName,savingsPartition:p.account,isRetired:p.isRetired}));
    const rows=await Promise.all(goals.map(async g=>{
      const summary=summaries.find(x=>x.account===g.savingsPartition);
      const savedCents=Math.round((summary?.counts||[]).reduce((sum,n,i)=>sum+Number(n||0)*D[i]*100,0)+Number(summary?.digitalCents||0));
      const txs=await S.getTransactionsByDateRange(g.createdDate,g.targetDate,g.savingsPartition,100000);
      const paid=new Set();
      const dates=W.goalOccurrenceDates(g.createdDate,g.targetDate,g.schedule||{frequency:"none"});
      txs.records.slice().sort((a,b)=>W.transactionDateKey(a.date).localeCompare(W.transactionDateKey(b.date))).forEach(tx=>{
        const incoming=(tx.entries||[]).some(e=>e.account===g.savingsPartition&&entryCents(e)>0);
        const date=W.transactionDateKey(tx.date);
        if(!incoming||!date)return;
        const occurrence=dates.find(value=>value<=date&&!paid.has(value))||dates.find(value=>!paid.has(value));
        if(occurrence)paid.add(occurrence);
      });
      const saved=Math.max(0,savedCents);
      return [g.id,{saved,paid,plan:W.calculateGoalRecovery(g.targetCents,saved,dates,paid,today(),g.preferredCents||0)}];
    }));
    states=new Map(rows);render();
  }
  function scheduleText(g){const s=g.schedule||{};if(s.frequency==="daily")return "Daily";if(s.frequency==="weekly")return "Every "+["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"][Number(s.weekday)||0];if(s.frequency==="monthly")return "Monthly · day "+(s.monthDay||1)+" (last day in shorter months)";return "No recurring top-up";}
  function render(){
    const list=$("goalList");
    if(list){
      if(!goals.length)list.innerHTML='<div class="empty-state">Choose an existing partition and enable a savings target.</div>';
      else list.innerHTML=goals.map(g=>{
        const s=states.get(g.id);if(!s)return "";
        const p=Math.min(100,Math.round(s.saved/g.targetCents*100));
        const status=g.isRetired?"Retired":g.paused?"Paused":s.saved>=g.targetCents?"Complete":(g.schedule.frequency==="none"?"Manual goal":s.plan.dueDates.length?"Top-up due":s.plan.onTrack?"On track":"Needs attention");
        return '<article class="goal-card" data-goal-partition="'+esc(g.id)+'"><div class="goal-card-heading"><div><h2>'+esc(g.name)+'</h2><p class="goal-card-meta">'+status+' · '+dateText(g.targetDate)+'</p></div><strong>'+money(s.saved)+'</strong></div><div class="goal-progress-track" role="progressbar" aria-label="'+esc(g.name)+' progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="'+p+'"><span style="width:'+p+'%"></span></div><div class="goal-card-stats"><span>'+money(Math.max(0,g.targetCents-s.saved))+' left of '+money(g.targetCents)+'</span><span>'+p+'%</span></div><p class="goal-card-meta">'+(s.plan.nextDueDate?"Next top-up "+dateText(s.plan.nextDueDate):scheduleText(g))+'</p>'+(s.plan.dueDates.length?'<p class="goal-due-note">'+s.plan.dueDates.length+' missed top-up(s)</p>':"")+'<div class="goal-card-actions">'+(g.isRetired?"":'<button type="button" class="primary-button" data-goal-action="contribute" data-goal-id="'+esc(g.id)+'">Add to goal</button>')+(g.isRetired?"":'<button type="button" class="secondary-button" data-goal-action="edit" data-goal-id="'+esc(g.id)+'">Edit</button>')+(g.isRetired?"":'<button type="button" class="text-button" data-goal-action="pause" data-goal-id="'+esc(g.id)+'">'+(g.paused?"Resume":"Pause")+'</button>')+'<button type="button" class="text-button" data-goal-action="delete" data-goal-id="'+esc(g.id)+'">Remove goal</button></div></article>';
      }).join("");
    }
    renderReminder();populateParts();
    if($("goalFormDetails")&&!goals.length&&!editing)$("goalFormDetails").open=true;
  }
  function renderReminder(){
    const b=$("goalReminder"),clock=new Date().toTimeString().slice(0,5);if(!b)return;
    const due=goals.map(g=>({g,s:states.get(g.id)})).filter(x=>x.s&&!x.g.isRetired&&!x.g.paused&&x.s.saved<x.g.targetCents&&x.s.plan.dueDates.length&&clock>=(x.g.reminderTime||"09:00")).sort((a,c)=>a.s.plan.dueDates[0].localeCompare(c.s.plan.dueDates[0]));
    if(!due.length){b.hidden=true;b.innerHTML="";return;}
    const g=due[0].g,s=due[0].s,n=s.plan.dueDates.length;
    b.hidden=false;const recovery=s.plan.futureDates.length?" Catch up with "+money(s.plan.catchUpCents)+" now, or spread it at "+money(s.plan.spreadCents)+" per remaining top-up.":" No future top-up dates remain; catch up with "+money(s.plan.catchUpCents)+" now.";
    b.innerHTML='<div class="goal-reminder-copy"><p class="eyebrow">GOAL TOP-UP</p><h2>'+esc(g.name)+'</h2><p>'+(n>1?n+" top-ups are due.":"Your scheduled top-up is due.")+recovery+'</p></div><button type="button" class="primary-button" data-goal-action="remind" data-goal-id="'+esc(g.id)+'">Add to goal</button>';
  }
  function populateParts(selected){
    const el=$("goalSavingsPartition");if(!el)return;
    const v=selected||el.value;
    const choices=activeParts().filter(p=>!p.goal||p.account===v);
    el.innerHTML=choices.map(p=>'<option value="'+esc(p.account)+'">'+esc(p.displayName)+'</option>').join("");
    if(v&&choices.some(p=>p.account===v))el.value=v;
    if(!el.options.length)el.innerHTML='<option value="">Create a partition first</option>';
  }
  const goalScreenMarkup = "<section class=\"screen\" id=\"goalsScreen\">\n        <div class=\"screen-heading\"><div><button type=\"button\" class=\"text-button back-to-overview\" data-screen=\"dashboardScreen\">← Overview</button><p class=\"eyebrow\">SAVINGS</p><h1>Goals</h1></div><button type=\"button\" class=\"text-button\" id=\"newGoalButton\">Enable goal</button></div>\n        <details class=\"goal-form-details\" id=\"goalFormDetails\"><summary id=\"goalFormSummary\">Enable a goal on a partition</summary>\n          <form id=\"goalForm\" class=\"goal-form\">\n            <div class=\"goal-form-grid\">\n              <label class=\"field-label\">Partition<select id=\"goalSavingsPartition\" required></select></label>\n              <label class=\"field-label\">Target amount (PHP)<input id=\"goalTargetAmount\" type=\"number\" min=\"0.01\" step=\"0.01\" inputmode=\"decimal\" required></label>\n              <label class=\"field-label\">Target date<input id=\"goalTargetDate\" type=\"date\" required></label>\n              <label class=\"field-label\">Top-up schedule<select id=\"goalFrequency\"><option value=\"none\">No recurring top-up</option><option value=\"daily\">Daily</option><option value=\"weekly\">Weekly</option><option value=\"monthly\">Monthly</option></select></label>\n              <label class=\"field-label\" id=\"goalWeekdayWrap\" hidden>Day of week<select id=\"goalWeekday\"><option value=\"0\">Sunday</option><option value=\"1\" selected>Monday</option><option value=\"2\">Tuesday</option><option value=\"3\">Wednesday</option><option value=\"4\">Thursday</option><option value=\"5\">Friday</option><option value=\"6\">Saturday</option></select></label>\n              <label class=\"field-label\" id=\"goalMonthDayWrap\" hidden>Day of month<input id=\"goalMonthDay\" type=\"number\" min=\"1\" max=\"31\" value=\"1\"></label>\n              <label class=\"field-label\">Preferred top-up (optional)<input id=\"goalPreferredAmount\" type=\"number\" min=\"0.01\" step=\"0.01\" inputmode=\"decimal\"></label>\n              <label class=\"field-label\">Reminder time<input id=\"goalReminderTime\" type=\"time\" value=\"09:00\"></label>\n            </div>\n            <p class=\"form-note\" id=\"goalMonthRule\" hidden>If a month has fewer days, the top-up uses that month's last day.</p>\n            <div class=\"dialog-actions\"><button type=\"button\" class=\"secondary-button\" id=\"cancelGoalEdit\" hidden>Cancel</button><button type=\"submit\" class=\"primary-button\" id=\"saveGoalButton\">Enable goal</button></div>\n            <p class=\"form-error\" id=\"goalFormError\" role=\"alert\"></p>\n          </form>\n        </details>\n        <div id=\"goalList\" class=\"goal-list\"></div>\n        <p class=\"form-note\">A goal is a partition. Its progress is its ordinary balance; contributions remain normal transfers in history.</p>\n      </section>";
  const goalDialogMarkup = "<dialog id=\"goalContributionDialog\" class=\"edit-dialog goal-contribution-dialog\" aria-labelledby=\"goalContributionTitle\" aria-describedby=\"goalContributionSummary\">\n    <form id=\"goalContributionForm\">\n      <h2 id=\"goalContributionTitle\">Add to goal</h2><p class=\"form-note\" id=\"goalContributionSummary\"></p>\n      <label class=\"field-label\">From partition<select id=\"goalContributionSource\" required></select></label>\n      <div id=\"goalContributionStrategyWrap\" hidden><label class=\"field-label\">Missed top-ups<select id=\"goalContributionStrategy\"><option value=\"catchup\">Catch up missed top-ups</option><option value=\"spread\">Spread across remaining dates</option></select></label></div>\n      <div id=\"goalContributionModeWrap\"><label class=\"field-label\">Contribution type<select id=\"goalContributionMode\"></select></label></div>\n      <label class=\"field-label\" id=\"goalContributionAmountWrap\">Amount (PHP)<input id=\"goalContributionAmount\" type=\"number\" min=\"0.01\" step=\"0.01\" inputmode=\"decimal\"></label>\n      <div id=\"goalCashFields\" hidden><div id=\"goalDenominationInputs\" class=\"goal-denomination-grid\"></div><p class=\"form-note\" id=\"goalCashAmount\"></p></div>\n      <p class=\"form-error\" id=\"goalContributionError\" role=\"alert\"></p>\n      <div class=\"dialog-actions\"><button type=\"button\" class=\"secondary-button\" id=\"cancelGoalContribution\">Cancel</button><button type=\"submit\" class=\"primary-button\">Add contribution</button></div>\n    </form>\n  </dialog>";
  const goalStyles = ".goal-reminder{display:flex;align-items:center;justify-content:space-between;gap:14px;margin:0 0 20px;padding:16px;border:1px solid var(--line);border-left:4px solid var(--blue);border-radius:15px;background:var(--card);box-shadow:var(--shadow)}\n.goal-reminder[hidden]{display:none!important}.goal-reminder-copy{min-width:0}.goal-reminder h2{font-size:16px;margin:0 0 5px}.goal-reminder p:not(.eyebrow){font-size:11px;line-height:1.5;color:var(--muted);margin:0}.goal-reminder .primary-button{width:auto;min-width:112px;padding:0 13px}\n.goal-form-details,.goal-card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:15px;margin-bottom:12px}.goal-form-details summary{font-size:12px;font-weight:700;color:var(--blue);cursor:pointer}.goal-form{margin-top:15px}.goal-form-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 12px}.goal-form select,.goal-contribution-dialog select{display:block;width:100%;height:44px;margin-top:7px;padding:0 10px;border:1px solid var(--line);border-radius:10px;background:var(--card);color:var(--ink);font:12px system-ui}\n.goal-card-heading,.goal-card-stats{display:flex;align-items:center;justify-content:space-between;gap:10px}.goal-card-heading h2{font-size:15px;margin:0 0 4px;overflow-wrap:anywhere}.goal-card-heading>strong{font-size:16px;white-space:nowrap}.goal-card-meta{font-size:10px;color:var(--muted);margin:5px 0}.goal-progress-track{height:8px;overflow:hidden;background:var(--line);border-radius:10px;margin:13px 0 7px}.goal-progress-track span{display:block;height:100%;background:var(--blue);border-radius:10px}.goal-card-stats{font-size:10px;color:var(--muted)}.goal-due-note{font-size:10px;color:var(--red);margin:8px 0}\n.goal-card-actions{display:flex;gap:7px;flex-wrap:wrap;margin-top:13px}.goal-card-actions button{width:auto;min-width:0;min-height:38px;padding:0 11px;font-size:10px}.goal-card-actions .primary-button{flex:1}.goal-denomination-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.goal-denomination-grid label{font-size:10px;color:var(--muted)}.goal-denomination-grid input{display:block;width:100%;min-height:40px;margin-top:4px;border:1px solid var(--line);border-radius:8px;padding:0 8px;background:var(--card);color:var(--ink)}\n@media(max-width:420px){.goal-reminder{align-items:stretch;flex-direction:column}.goal-reminder .primary-button{width:100%}.goal-form-grid{grid-template-columns:1fr}.goal-card-actions .primary-button{flex-basis:100%}}";
  function ensureGoalUI(){
    const openGoalsButton=$("openGoalsButton");if(openGoalsButton)openGoalsButton.dataset.screen="goalsScreen";
    if(!$("goalsScreen")){const ledger=$("ledgerScreen");if(ledger)ledger.insertAdjacentHTML("beforebegin",goalScreenMarkup);}
    if(!$("goalContributionDialog"))document.body.insertAdjacentHTML("beforeend",goalDialogMarkup);
    if(!$("goalStyles")){const style=document.createElement("style");style.id="goalStyles";style.textContent=goalStyles;document.head.appendChild(style);}
  }
  function notifyPartitionChange(){document.dispatchEvent(new Event("wallet:partitions-changed"));}
  function scheduleFields(){const f=$("goalFrequency").value;$("goalWeekdayWrap").hidden=f!=="weekly";$("goalMonthDayWrap").hidden=f!=="monthly";$("goalMonthRule").hidden=f!=="monthly";}
  function resetForm(){
    editing=null;$("goalForm").reset();$("goalSavingsPartition").disabled=false;$("goalReminderTime").value="09:00";$("goalFrequency").value="none";$("goalTargetDate").min=today();$("goalFormError").textContent="";$("saveGoalButton").textContent="Enable goal";$("cancelGoalEdit").hidden=true;$("goalFormSummary").textContent="Enable a goal on a partition";populateParts();scheduleFields();
  }
  function editGoal(g){
    editing=g.id;$("goalFormDetails").open=true;populateParts(g.savingsPartition);$("goalSavingsPartition").value=g.savingsPartition;$("goalSavingsPartition").disabled=true;$("goalTargetAmount").value=(g.targetCents/100).toFixed(2);$("goalTargetDate").value=g.targetDate;$("goalTargetDate").min=today();$("goalFrequency").value=(g.schedule||{}).frequency||"none";$("goalWeekday").value=String((g.schedule||{}).weekday??1);$("goalMonthDay").value=String((g.schedule||{}).monthDay??1);$("goalPreferredAmount").value=g.preferredCents?(g.preferredCents/100).toFixed(2):"";$("goalReminderTime").value=g.reminderTime||"09:00";$("saveGoalButton").textContent="Save changes";$("cancelGoalEdit").hidden=false;$("goalFormSummary").textContent="Edit goal";scheduleFields();$("goalTargetAmount").focus();
  }
  async function saveGoal(e){
    e.preventDefault();const error=$("goalFormError");error.textContent="";
    try{
      const account=editing||$("goalSavingsPartition").value,partition=part(account),target=cents($("goalTargetAmount").value),date=$("goalTargetDate").value;
      if(!partition||partition.isRetired)throw Error("Choose an active partition.");
      if(!date||date<today())throw Error("Choose today or a future target date.");
      W.goalOccurrenceDates(today(),date,{frequency:"none"});
      const frequency=$("goalFrequency").value,schedule={frequency};
      if(frequency==="weekly")schedule.weekday=Number($("goalWeekday").value);
      if(frequency==="monthly")schedule.monthDay=Number($("goalMonthDay").value);
      const preferred=$("goalPreferredAmount").value.trim()?cents($("goalPreferredAmount").value):0;
      const config={targetCents:target,targetDate:date,schedule,preferredCents:preferred,reminderTime:$("goalReminderTime").value||"09:00",createdDate:editing?partition.goal.createdDate:today(),paused:editing?partition.goal.paused:false};
      await S.setPartitionGoal(account,config);notifyPartitionChange();resetForm();$("goalFormDetails").open=false;await refresh();
    }catch(err){error.textContent=err.message||"Could not save this goal.";}
  }
  function modes(src,dst){const a=[];if(src.type!=="physical"&&dst.type!=="physical")a.push("digital");if(src.type!=="digital"&&dst.type!=="digital")a.push("cash");return a;}
  function cashCounts(value){let pesos=Math.ceil(value/100);return D.map(d=>{const n=Math.floor(pesos/d);pesos-=n*d;return n;});}
  function drawCash(counts){$("goalDenominationInputs").innerHTML=D.map((d,i)=>'<label><span>₱'+d.toLocaleString("en-PH")+'</span><input type="number" min="0" step="1" inputmode="numeric" data-goal-denomination="'+i+'" value="'+(counts[i]||0)+'" aria-label="'+d+' peso notes or coins"></label>').join("");cashTotal();}
  function readCash(){return Array.from($("goalDenominationInputs").querySelectorAll("[data-goal-denomination]")).map(x=>{const n=Number(x.value||0);if(!Number.isSafeInteger(n)||n<0)throw Error("Cash counts must be whole, non-negative numbers.");return n;});}
  function cashTotal(){if(!$("goalCashAmount"))return;const a=Array.from($("goalDenominationInputs").querySelectorAll("[data-goal-denomination]")).map(x=>Number(x.value||0));$("goalCashAmount").textContent="Cash top-up · "+money(a.reduce((s,n,i)=>s+n*D[i]*100,0));}
  function syncMode(){
    const g=goals.find(x=>x.id===active),src=part($("goalContributionSource").value),dst=g&&part(g.savingsPartition),opts=src&&dst?modes(src,dst):[],el=$("goalContributionMode"),current=el.value;
    el.innerHTML=opts.map(x=>'<option value="'+x+'">'+(x==="cash"?"Cash denominations":"Digital balance")+'</option>').join("");
    if(!opts.length)$("goalContributionError").textContent="Choose a source partition compatible with this goal partition.";
    $("goalContributionModeWrap").hidden=opts.length<=1;el.value=opts.includes(current)?current:(opts[0]||"");
    const cash=el.value==="cash";$("goalCashFields").hidden=!cash;$("goalContributionAmountWrap").hidden=cash;
    if(cash){const p=states.get(active).plan,n=$("goalContributionStrategy").value==="spread"?p.spreadCents:p.catchUpCents;drawCash(cashCounts(Math.max(100,n||p.perOccurrenceCents||100)));}
  }
  function suggest(){
    const s=states.get(active);if(!s)return;const n=$("goalContributionStrategy").value==="spread"?s.plan.spreadCents:(s.plan.catchUpCents||s.plan.perOccurrenceCents);
    if($("goalContributionMode").value==="cash")drawCash(cashCounts(Math.max(100,n)));else $("goalContributionAmount").value=(Math.max(1,n)/100).toFixed(2);
    $("goalContributionSummary").textContent=s.plan.dueDates.length>1?"Missed "+s.plan.dueDates.length+" top-ups. Catch up "+money(s.plan.catchUpCents)+" or spread "+money(s.plan.remainingCents)+" across "+s.plan.futureDates.length+" future top-ups.":"Suggested top-up: "+money(n)+". Saved so far: "+money(s.saved)+".";
  }
  function openContribution(gid){
    const g=goals.find(x=>x.id===gid),s=states.get(gid);if(!g||!s)return;const dst=part(g.savingsPartition);
    if(!dst||dst.isRetired){alert("Reactivate this partition before adding a contribution.");return;}
    active=gid;$("goalContributionTitle").textContent="Add to "+g.name;
    const sources=activeParts().filter(p=>p.account!==g.savingsPartition);
    if(!sources.length){alert("Create another partition to transfer savings into this goal.");return;}
    $("goalContributionSource").innerHTML=sources.map(p=>'<option value="'+esc(p.account)+'">'+esc(p.displayName)+'</option>').join("");
    $("goalContributionStrategyWrap").hidden=!s.plan.dueDates.length;
    const spreadOption=$("goalContributionStrategy").querySelector('option[value="spread"]');spreadOption.disabled=s.plan.futureDates.length===0;
    $("goalContributionStrategy").value="catchup";$("goalContributionError").textContent="";syncMode();suggest();$("goalContributionDialog").showModal();
  }
  async function saveContribution(e){
    e.preventDefault();const error=$("goalContributionError");error.textContent="";
    try{
      const g=goals.find(x=>x.id===active),s=states.get(active),src=part($("goalContributionSource").value),dst=g&&part(g.savingsPartition);
      if(!g||!s||!src||!dst||src.account===dst.account)throw Error("Choose different source and goal partitions.");
      const summary=summaries.find(x=>x.account===src.account),mode=$("goalContributionMode").value;
      let counts=Array(9).fill(0),digital=0,total=0;
      if(mode==="cash"){counts=readCash();total=counts.reduce((a,n,i)=>a+n*D[i]*100,0);if(total<=0)throw Error("Enter at least one cash denomination.");if(counts.some((n,i)=>n>Number(summary?.counts?.[i]||0)))throw Error("The source partition does not have enough of those denominations.");}
      else if(mode==="digital"){total=cents($("goalContributionAmount").value);if(total>Number(summary?.digitalCents||0))throw Error("The source partition does not have enough digital balance.");digital=total/100;}
      else throw Error("Choose a supported contribution type.");
      const from={account:src.account,displayName:src.displayName,counts:counts.map(n=>-n),digital:-digital},to={account:dst.account,displayName:dst.displayName,counts:counts.slice(),digital:digital};
      W.validateMovementType(src.type,from);W.validateMovementType(dst.type,to);
      const tx=W.createTransactionRecord(id(),today(),"Transfer to "+g.name,[from,to],new Date().toISOString(),D);
      await S.saveTransaction(tx);await refresh();notifyPartitionChange();$("goalContributionDialog").close();
    }catch(err){error.textContent=err.message||"Could not save this contribution.";}
  }
  async function action(e){
    const b=e.target.closest("[data-goal-action]");if(!b)return;const g=goals.find(x=>x.id===b.dataset.goalId);if(!g)return;
    switch(b.dataset.goalAction){
      case "contribute":case "remind":openContribution(g.id);break;
      case "edit":editGoal(g);break;
      case "pause":await S.setPartitionGoal(g.id,{targetCents:g.targetCents,targetDate:g.targetDate,schedule:{...g.schedule},preferredCents:g.preferredCents,reminderTime:g.reminderTime,createdDate:g.createdDate,paused:!g.paused});notifyPartitionChange();await refresh();break;
      case "delete":if(confirm("Remove the goal settings from this partition? Its balance and transaction history will remain unchanged.")){await S.setPartitionGoal(g.id,null);notifyPartitionChange();if(editing===g.id)resetForm();await refresh();}break;
    }
  }
  function events(){
    $("goalForm").addEventListener("submit",saveGoal);$("goalFrequency").addEventListener("change",scheduleFields);
    $("newGoalButton").addEventListener("click",()=>{resetForm();$("goalFormDetails").open=true;$("goalSavingsPartition").focus();});
    $("cancelGoalEdit").addEventListener("click",resetForm);$("goalList").addEventListener("click",action);$("goalReminder").addEventListener("click",action);
    $("goalContributionForm").addEventListener("submit",saveContribution);
    $("goalContributionSource").addEventListener("change",()=>{syncMode();suggest();});
    $("goalContributionMode").addEventListener("change",()=>{syncMode();suggest();});
    $("goalContributionStrategy").addEventListener("change",suggest);$("goalDenominationInputs").addEventListener("input",cashTotal);
    $("cancelGoalContribution").addEventListener("click",()=>$("goalContributionDialog").close());
    document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh().catch(()=>{});});setInterval(renderReminder,60000);
  }
  async function boot(n=0){
    try{parts=await S.getPartitions();populateParts();resetForm();events();await refresh();readyResolve();}
    catch(e){if(n<60)setTimeout(()=>boot(n+1),100);else readyResolve();}
  }
  if(S&&W&&$("goalReminder")){const start=()=>{ensureGoalUI();boot();};if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",start,{once:true});else start();}
})();
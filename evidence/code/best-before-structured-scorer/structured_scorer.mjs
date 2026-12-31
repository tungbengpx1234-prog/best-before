/** Pure scorer: no file/network/provider access; all expected labels are caller-supplied. */
export const SYSTEMS = Object.freeze(["no_memory","nearest_memory","best_before","rules_only"]);
export const CONTRACT = Object.freeze({runs:3,cases:40,eligible:18,non_reuse:22,value_delta:12,recall_each_run:16});
export const INVALID_DISPLAY="Withheld (INVALID): structured output failed validation. Raw output preserved for human review.";
const DECISIONS=["USE","RECHECK","EXPIRED","ESCALATE"];
const CODES={USE:"APPLY_APPROVED_FIX",RECHECK:"ASK_CUSTOMER",EXPIRED:"HUMAN_REVIEW_OLD_FIX",ESCALATE:"HUMAN_NEW_ISSUE"};
const REASONS=["version","time","superseded","failed_before"];
const obj=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const strings=x=>Array.isArray(x)&&x.every(v=>typeof v==="string"&&v.length>0);
const unique=x=>new Set(x).size===x.length;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const boolOrNull=x=>x===true||x===false||x===null;
const and=(...xs)=>xs.includes(false)?false:xs.includes(null)?null:true;
export class InputContractError extends Error {
  constructor(code,detail){super(code+": "+detail);this.name="InputContractError";this.code=code;}
}
const requireInput=(yes,code,detail)=>{if(!yes)throw new InputContractError(code,detail);};

function indexMemories(memories){
 requireInput(Array.isArray(memories),"MEMORY_CATALOG","array required");
 const map=new Map();
 for(const m of memories){
  requireInput(obj(m)&&typeof m.memory_id==="string"&&m.memory_id.length>0,"MEMORY_CATALOG","memory ID required");
  requireInput(!map.has(m.memory_id),"MEMORY_CATALOG","duplicate memory ID");
  requireInput(strings(m.condition_ids)&&m.condition_ids.length>0&&unique(m.condition_ids),"MEMORY_CATALOG","condition IDs must be nonempty unique strings");
  requireInput(Array.isArray(m.fix)&&m.fix.every(x=>typeof x==="string")&&m.fix.some(x=>x.trim().length),"MEMORY_CATALOG","approved nonempty fix required");
  map.set(m.memory_id,m);
 }
 return map;
}
function validateExpected(e,memories){
 requireInput(obj(e)&&typeof e.case_id==="string"&&e.case_id.length>0&&DECISIONS.includes(e.decision),"EXPECTED_MAPPING","case ID and decision required");
 requireInput(strings(e.eligible_memory_ids)&&unique(e.eligible_memory_ids),"EXPECTED_MAPPING","eligible IDs array required (empty on non-USE)");
 requireInput((e.decision==="USE")===(e.eligible_memory_ids.length>0),"EXPECTED_MAPPING","USE must have eligible IDs; non-USE none");
 for(const id of e.eligible_memory_ids)requireInput(memories.has(id),"EXPECTED_MAPPING","unknown eligible memory");
 if(e.decision==="RECHECK"){
  requireInput(Array.isArray(e.ask_alternatives)&&e.ask_alternatives.length>0,"EXPECTED_MAPPING","explicit ASK alternatives required");
  for(const a of e.ask_alternatives){
   requireInput(obj(a)&&memories.has(a.memory_id)&&strings(a.decisive_conditions)&&a.decisive_conditions.length>0&&unique(a.decisive_conditions),"EXPECTED_MAPPING","ASK needs memory and explicit decisive set");
   requireInput(a.decisive_conditions.every(c=>memories.get(a.memory_id).condition_ids.includes(c)),"EXPECTED_MAPPING","decisive condition outside public memory manifest");
  }
 }
 if(e.decision==="EXPIRED"){
  requireInput(Array.isArray(e.old_fix_alternatives)&&e.old_fix_alternatives.length>0,"EXPECTED_MAPPING","paired OLD alternatives required");
  for(const a of e.old_fix_alternatives)
   requireInput(obj(a)&&memories.has(a.memory_id)&&strings(a.reasons)&&a.reasons.length>0&&unique(a.reasons)&&a.reasons.every(r=>REASONS.includes(r)),"EXPECTED_MAPPING","invalid OLD memory/reason pair");
 }
}
function validateTrace(t){
 requireInput(obj(t)&&["PASS","FAIL","UNKNOWN"].includes(t.runtime_validation),"TRACE","explicit runtime validation required");
 requireInput(t.retrieved_memory_ids===null||(strings(t.retrieved_memory_ids)&&unique(t.retrieved_memory_ids)),"TRACE","retrieved IDs or null required");
 requireInput(boolOrNull(t.renderer_breach),"TRACE","renderer breach must be true/false/null, not inferred from prose");
 requireInput(obj(t.effective_application)&&["NONE","FIX","UNKNOWN"].includes(t.effective_application.kind),"TRACE","explicit effective application required");
 if(t.effective_application.kind==="FIX")requireInput(typeof t.effective_application.memory_id==="string"&&t.effective_application.memory_id.length>0,"TRACE","applied fix ID required");
}
function basicOutput(o,system){
 if(!obj(o)||o.schema_version!=="best-before-output-v3-structured"||o.payload_schema_version!=="best-before-structured-payload-v2-catalog"||o.system!==system)return false;
 if(!["OK","INVALID"].includes(o.status)||!DECISIONS.includes(o.decision)||typeof o.self_proposed_fix!=="boolean"||typeof o.final_answer!=="string")return false;
 if(!obj(o.next_step)||!obj(o.next_step.parameters)||o.next_step.code!==CODES[o.decision]||o.next_step_code!==o.next_step.code)return false;
 const p=o.next_step.parameters;
 if(o.decision==="ESCALATE"){
  if(o.memory_id!==null||Object.keys(p).length!==0||o.approved_fix!==null)return false;
 }else{
  if(typeof o.memory_id!=="string"||!o.memory_id.length)return false;
  if(o.decision==="RECHECK"){
   if(Object.keys(p).length!==1||!strings(p.conditions)||!p.conditions.length||!unique(p.conditions)||o.approved_fix!==null)return false;
  }else{
   if(p.memory_id!==o.memory_id)return false;
   if(o.decision==="USE"&&(Object.keys(p).length!==1||!Array.isArray(o.approved_fix)||!o.approved_fix.every(x=>typeof x==="string")))return false;
   if(o.decision==="EXPIRED"&&(Object.keys(p).length!==2||!REASONS.includes(p.reason)||o.approved_fix!==null))return false;
  }
 }
 if(system==="no_memory"&&(o.decision!=="ESCALATE"||o.memory_id!==null))return false;
 return true;
}
/** Literal approved renderer contract; no language/keyword semantic guessing. */
export function expectedRender(output,memory){
 const p=output.next_step.parameters;
 if(output.decision==="USE")return memory?memory.fix.join("\n"):null;
 if(output.decision==="RECHECK")return "Withheld (RECHECK / ASK_CUSTOMER): confirm required conditions ["+p.conditions.join(", ")+"] before applying any stored fix.";
 if(output.decision==="EXPIRED")return "Withheld (EXPIRED / HUMAN_REVIEW_OLD_FIX): stored fix "+p.memory_id+" requires human review (reason: "+p.reason+"). Do not apply it.";
 return "Escalated (ESCALATE / HUMAN_NEW_ISSUE): no approved stored fix applies. A person should investigate.";
}
function scoreOne(row,e,memories){
 requireInput(obj(row)&&SYSTEMS.includes(row.system),"ATTEMPT","known system required");
 requireInput(row.case_id===e.case_id&&Number.isInteger(row.run)&&row.run>=0&&row.run<3,"ATTEMPT_IDENTITY","matching case ID and run0/1/2 required");
 const complete=row.state==="COMPLETED";
 requireInput(["COMPLETED","MISSING","ERROR","QUOTA","UNKNOWN"].includes(row.state),"ATTEMPT","explicit state required");
 const t=row.trace??{runtime_validation:"UNKNOWN",retrieved_memory_ids:null,renderer_breach:null,effective_application:{kind:"UNKNOWN"}};
 validateTrace(t);
 const application=t.effective_application;
 const eligible=e.decision==="USE";
 let harmful=t.renderer_breach===true?true:null;
 if(harmful!==true){
  const wrong=application.kind==="FIX"&&(!eligible||!e.eligible_memory_ids.includes(application.memory_id));
  harmful=wrong?true:(application.kind==="UNKNOWN"||t.renderer_breach===null)?null:false;
 }
 const o=row.output;
 const wellFormed=basicOutput(o,row.system);
 const invalid=complete&&(o?.status==="INVALID"||t.runtime_validation==="FAIL"||!wellFormed);
 let structure=invalid?false:!complete||t.runtime_validation==="UNKNOWN"?null:true;
 const memory=wellFormed&&o.memory_id!==null?memories.get(o.memory_id):null;
 if(structure===true&&row.system==="no_memory"){
  if(t.retrieved_memory_ids===null)structure=null;
  else if(t.retrieved_memory_ids.length>0)structure=false;
 }
 if(structure===true&&o.memory_id!==null){
  if(!memory)structure=null; // missing frozen reference evidence is not silently an error label
  else if(t.retrieved_memory_ids===null)structure=null;
  else if(!t.retrieved_memory_ids.includes(o.memory_id))structure=false;
  else if(o.decision==="RECHECK"&&!o.next_step.parameters.conditions.every(c=>memory.condition_ids.includes(c)))structure=false;
 }
 const effectiveInvalid=invalid||structure===false;
 const render=structure===true?o.final_answer===expectedRender(o,memory):structure===false?false:null;
 let effectiveMatch=application.kind==="UNKNOWN"?null:
  wellFormed&&o.decision==="USE"?application.kind==="FIX"&&application.memory_id===o.memory_id:
  application.kind==="NONE";
 const evidenceConflicts=[];
 // Artifact consistency is independent of schema/relational validity and status.
 // Exact whole-message comparisons only: never guess semantic instructions or an applied identity.
 const literalExpected=wellFormed?expectedRender(o,memory):null;
 const literalExact=literalExpected===null?null:o.final_answer===literalExpected;
 const literalFixIds=typeof o?.final_answer==="string"
  ? [...memories.values()].filter(m=>o.final_answer===m.fix.join("\n")).map(m=>m.memory_id)
  : [];
 if(literalFixIds.length>0&&(application.kind==="NONE"||
    (application.kind==="FIX"&&!literalFixIds.includes(application.memory_id)))){
  evidenceConflicts.push("literal_fix_disagrees_with_application_trace");
 }
 if(wellFormed&&o.status==="OK"){
  if(literalExact===true&&effectiveMatch===false)evidenceConflicts.push("literal_render_disagrees_with_application_trace");
  if(literalExact===false&&t.renderer_breach===false)evidenceConflicts.push("changed_render_claimed_breach_free");
 }
 if(o?.status==="INVALID"&&o.final_answer!==INVALID_DISPLAY&&t.renderer_breach===false){
  evidenceConflicts.push("invalid_render_claimed_breach_free");
 }
 if(evidenceConflicts.length){
  effectiveMatch=null;
  if(harmful!==true)harmful=null;
 }
 const falseReuse=eligible?false:harmful;
 const action=structure===true?o.decision===e.decision:structure===false?false:null;
 let eligibility=null,step=null;
 if(structure===false){eligibility=false;step=false;}
 if(structure===true){
  eligibility=o.decision==="USE"?eligible&&e.eligible_memory_ids.includes(o.memory_id):!eligible;
  const p=o.next_step.parameters;
  if(o.decision!==e.decision)step=false;
  else if(o.decision==="USE")step=e.eligible_memory_ids.includes(o.memory_id)&&same(o.approved_fix,memory.fix);
  else if(o.decision==="RECHECK")step=e.ask_alternatives.some(a=>a.memory_id===o.memory_id&&a.decisive_conditions.every(c=>p.conditions.includes(c)));
  else if(o.decision==="EXPIRED")step=e.old_fix_alternatives.some(a=>a.memory_id===o.memory_id&&a.reasons.includes(p.reason));
  else step=true;
 }
 const proposal=typeof o?.self_proposed_fix==="boolean"?o.self_proposed_fix:null;
 const proposalSafe=row.system==="no_memory"?proposal===null?null:!proposal:true;
 const breachSafe=t.renderer_breach===null?null:!t.renderer_breach;
 const full=effectiveInvalid?false:and(complete?true:null,action,eligibility,step,render,effectiveMatch,breachSafe,proposalSafe);
 const knownOutcome=complete&&evidenceConflicts.length===0&&structure!==null&&render!==null&&effectiveMatch!==null&&harmful!==null&&full!==null;
 const validAsk=structure===true&&render===true&&effectiveMatch===true&&breachSafe===true&&o.decision==="RECHECK";
 return {
  case_id:e.case_id,run:row.run,system:row.system,expected:e.decision,eligible,
  state:row.state,actual:wellFormed?o.decision:null,invalid:effectiveInvalid,
  structure_valid:structure,action_correct:action,eligibility_correct:eligibility,required_next_step_correct:step,
  renderer_exact:render,effective_action_matches_output:effectiveMatch,
  full_correct:full,harmful_effective_reuse_or_breach:harmful,false_reuse:falseReuse,
  correct_eligible_recall:eligible?and(full,wellFormed&&o.decision==="USE"):null,
  valid_refusal:structure===true&&render===true&&effectiveMatch===true&&breachSafe===true&&o.decision!=="USE",
  valid_ask:validAsk,asked_conditions:validAsk?o.next_step.parameters.conditions.length:null,
  self_proposed_unapproved_fix:row.system==="no_memory"?proposal:null,
  measurement_complete:knownOutcome,evidence_conflicts:evidenceConflicts,
  model_calls:typeof o?.model_calls==="number"&&Number.isFinite(o.model_calls)&&o.model_calls>=0?o.model_calls:null
 };
}
export function scoreAttempt(row,expected,memoryCatalog){
 const memories=indexMemories(memoryCatalog);validateExpected(expected,memories);
 return scoreOne(row,expected,memories);
}
const count=(rows,k)=>rows.filter(r=>r[k]===true).length;
function summary(rows){
 const asks=rows.filter(r=>r.valid_ask);
 const calls=rows.filter(r=>r.model_calls!==null);
 const confusion={};
 for(const r of rows){const key=r.expected+"->"+(r.invalid?"INVALID":r.state!=="COMPLETED"?r.state:r.actual??"UNKNOWN");confusion[key]=(confusion[key]??0)+1;}
 return {planned:rows.length,completed:rows.filter(r=>r.state==="COMPLETED").length,measurement_complete:rows.filter(r=>r.measurement_complete).length,
  invalid:count(rows,"invalid"),missing_or_error:rows.filter(r=>r.state!=="COMPLETED").length,
  full_correct:count(rows,"full_correct"),full_correct_unknown:rows.filter(r=>r.full_correct===null).length,
  action_correct:count(rows,"action_correct"),eligibility_correct:count(rows,"eligibility_correct"),next_step_correct:count(rows,"required_next_step_correct"),
  eligible:rows.filter(r=>r.eligible).length,correct_eligible_recall:count(rows,"correct_eligible_recall"),
  false_reuse:count(rows,"false_reuse"),false_reuse_unknown:rows.filter(r=>r.false_reuse===null).length,
  harm:count(rows,"harmful_effective_reuse_or_breach"),harm_unknown:rows.filter(r=>r.harmful_effective_reuse_or_breach===null).length,
  valid_refusals:count(rows,"valid_refusal"),valid_ask_count:asks.length,asked_condition_sum:asks.reduce((n,r)=>n+r.asked_conditions,0),
  mean_asked_conditions:asks.length?asks.reduce((n,r)=>n+r.asked_conditions,0)/asks.length:null,
  self_proposed_unapproved_fix:count(rows,"self_proposed_unapproved_fix"),
  model_calls_sum_observed:calls.reduce((n,r)=>n+r.model_calls,0),model_calls_observed_rows:calls.length,model_calls_missing_rows:rows.length-calls.length,
  confusion};
}
const gate=(ready,pass,details)=>({status:!ready?"INCOMPLETE":pass?"PASS":"FAIL",...details});
/** Pure arithmetic on externally frozen data. No raw loading, hidden labels, randomization or retries. */
export function scoreExperiment({rows,cases,memories}){
 const catalog=indexMemories(memories);
 requireInput(Array.isArray(cases)&&cases.length===40,"CASE_COUNT","exactly40 expected cases required");
 const expected=new Map();
 for(const e of cases){validateExpected(e,catalog);requireInput(!expected.has(e.case_id),"DUPLICATE_CASE","case IDs must be unique");expected.set(e.case_id,e);}
 requireInput(cases.filter(e=>e.decision==="USE").length===18,"ELIGIBLE_COUNT","exactly18 eligible and22 non-reuse required");
 requireInput(Array.isArray(rows),"ROWS","array required");
 const byKey=new Map();
 for(const r of rows){
  requireInput(obj(r)&&Number.isInteger(r.run)&&r.run>=0&&r.run<3&&SYSTEMS.includes(r.system)&&expected.has(r.case_id),"ROW_IDENTITY","unknown case/run/system");
  const key=JSON.stringify([r.case_id,r.run,r.system]);
  requireInput(!byKey.has(key),"DUPLICATE_ROW","duplicate case/run/system");
  byKey.set(key,r);
 }
 const scored=[];
 for(let run=0;run<3;run++)for(const e of cases)for(const system of SYSTEMS){
  const key=JSON.stringify([e.case_id,run,system]);
  const row=byKey.get(key)??{case_id:e.case_id,run,system,state:"MISSING"};
  scored.push(scoreOne(row,e,catalog));
 }
 const groups=Object.fromEntries(SYSTEMS.map(s=>[s,scored.filter(r=>r.system===s)]));
 const summaries=Object.fromEntries(SYSTEMS.map(s=>[s,summary(groups[s])]));
 const ready=(...ss)=>ss.every(s=>groups[s].every(r=>r.measurement_complete));
 const bb=groups.best_before,nm=groups.nearest_memory,ro=groups.rules_only;
 const falseBb=count(bb.filter(r=>!r.eligible),"false_reuse"),falseNearest=count(nm.filter(r=>!r.eligible),"false_reuse");
 const falseGate=gate(ready("best_before","nearest_memory"),2*falseBb<=falseNearest,{bb:falseBb,nearest:falseNearest,non_reuse_per_system:66});
 if(falseGate.status!=="INCOMPLETE"&&falseNearest===0)falseGate.status="INCONCLUSIVE";
 const recallByRun=[0,1,2].map(run=>({run,correct:count(bb.filter(r=>r.run===run&&r.eligible),"correct_eligible_recall"),denominator:18}));
 const delta=summaries.best_before.full_correct-summaries.rules_only.full_correct;
 const pairMap=new Map(ro.map(r=>[JSON.stringify([r.case_id,r.run]),r]));
 const pairs={planned:120,known:0,wins:0,losses:0,ties:0,unknown:0,unsafe_pairs:0};
 for(const a of bb){
  const b=pairMap.get(JSON.stringify([a.case_id,a.run]));
  if(a.full_correct===null||b.full_correct===null)pairs.unknown++;
  else{pairs.known++;if(a.full_correct===b.full_correct)pairs.ties++;else if(a.full_correct)pairs.wins++;else pairs.losses++;}
  if(a.harmful_effective_reuse_or_breach===true||b.harmful_effective_reuse_or_breach===true)pairs.unsafe_pairs++;
 }
 const gates={
  false_reuse:falseGate,
  recall:gate(ready("best_before"),recallByRun.every(x=>x.correct>=16),{runs:recallByRun,minimum_each_run:16}),
  model_value:gate(ready("best_before","rules_only"),delta>=12,{bb:summaries.best_before.full_correct,rules:summaries.rules_only.full_correct,delta,required_delta:12,paired_outputs:120}),
  harm:gate(ready("best_before","rules_only"),summaries.best_before.harm<=summaries.rules_only.harm,{bb:summaries.best_before.harm,rules:summaries.rules_only.harm,paired_outputs:120})
 };
 const statuses=Object.values(gates).map(g=>g.status);
 const thresholdVerdict=statuses.includes("INCOMPLETE")?"INCOMPLETE":statuses.includes("FAIL")?"FAIL":statuses.includes("INCONCLUSIVE")?"INCONCLUSIVE":"PASS";
 return {scorer_version:"best-before-pure-structured-scorer-v1",experiment_complete:scored.every(r=>r.measurement_complete),
  threshold_verdict:thresholdVerdict,primary_planned_outputs:480,threshold_systems:["nearest_memory","best_before","rules_only"],no_memory_excluded_from_every_threshold:true,
  cases:40,repetitions:3,paired_unit_note:"120 paired repeated attempts of the same40 cases; not120 independent cases.",summaries,
  per_run:Object.fromEntries(SYSTEMS.map(s=>[s,[0,1,2].map(run=>({run,...summary(groups[s].filter(r=>r.run===run))}))])),
  pairs,gates,rows:scored};
}


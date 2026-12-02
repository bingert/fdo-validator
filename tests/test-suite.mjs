import { readFile, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { validateFDO } from '../src/validator-api.mjs';

const { values: options } = parseArgs({options: {
  step: {type:'string'}, pid: {type:'string'}, output: {type:'string', default:'test-results.json'}
}});
const matrix = JSON.parse(await readFile(new URL('./test-cases.json', import.meta.url), 'utf8'));
const cases = matrix.filter(t => (!options.step || t.step === options.step.toUpperCase()) && (!options.pid || t.pid === options.pid));
if (!cases.length) { console.error('No matching test cases.'); process.exit(2); }
const missingHandle = (message,pid) => message.includes(`Could not retrieve Handle ${pid}:`) && /responseCode=100\b/.test(message);
function assess(t,r,error) {
  if (t.expected === 'not_resolved') return !!error && missingHandle(error,t.pid);
  if (error || !r || r.identifier !== t.pid || !Array.isArray(r.errors)) return false;
  if (t.expected === 'valid') return r.result === 'valid' && r.errors.length === 0;
  if (r.result !== 'invalid') return false;
  // Reject infrastructure failures, including unexpected missing dependencies.
  const errors = r.errors;
  if (errors.some(e => /timed out|API request failed|non-JSON content|Cannot load attribute definition|Cannot inspect/i.test(e))) return false;
  const dangling = t.step === 'S-6' ? '21.11101/TEST-UNRESOLVED-PROFILE' : t.pid.endsWith('NC-S8-014') ? '21.11101/TEST-UNRESOLVED-ATTRIBUTE' : null;
  if (errors.some(e => e.includes('Could not retrieve Handle') && (!dangling || !missingHandle(e,dangling)))) return false;
  if (dangling && !errors.some(e => missingHandle(e,dangling))) return false;
  if (t.missing) return ['Type','Profile','Data'].every(n => errors.some(e => e.includes(`Mandatory attribute 0.FDO/${n} is missing`)) === t.missing.includes(n));
  const check = r.attribute_checks?.find(c => c.attribute === t.attribute);
  if (t.expected === 'cardinality') return check?.cardinality_ok === false;
  if (t.expected === 'value') return check?.cardinality_ok === true && check.value_checks.some(v => v.ok === false && v.errors.some(e => e.includes(t.errorContains)));
  return errors.some(e => e.includes(t.errorContains));
}
const results=[];
console.log(`FDO regression suite — ${cases.length} cases`);
for (const t of cases) {
  const start=performance.now(); let report=null, error=null;
  try { report=await validateFDO(t.pid); } catch(e) { error=String(e?.message ?? e); }
  const passed=assess(t,report,error);
  const durationMs=Math.round(performance.now()-start);
  results.push({...t,passed,durationMs,report,error});
  console.log(`${passed?'PASS':'FAIL'} ${t.pid} (${durationMs} ms) — ${t.description}`);
  if (!passed) console.log('  Actual:',error ?? JSON.stringify(report?.errors));
}
const summary={total:results.length,passed:results.filter(r=>r.passed).length,failed:results.filter(r=>!r.passed).length};
const byStep={};
for(const r of results){const s=byStep[r.step]??={total:0,passed:0,failed:0};s.total++;s[r.passed?'passed':'failed']++;}
console.table(byStep);
console.log(`${summary.passed}/${summary.total} passed; ${summary.failed} failed.`);
await writeFile(options.output,JSON.stringify({timestamp:new Date().toISOString(),summary,byStep,results},null,2)+'\n');
console.log(`Reports saved to ${options.output}`);
process.exitCode=summary.failed?1:0;

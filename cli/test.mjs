import { validateFDO } from '../src/validator-api.mjs';
const pid = process.argv[2];
if (!pid) { console.error('Usage: node test.mjs <PID>'); process.exitCode = 2; }
else {
  try { const report = await validateFDO(pid); console.log(JSON.stringify(report, null, 2)); process.exitCode = report.result === 'valid' ? 0 : 1; }
  catch (error) { console.log(JSON.stringify({identifier: pid, result: 'not_completed', error: error.message}, null, 2)); process.exitCode = 2; }
}

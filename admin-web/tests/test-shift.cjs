'use strict';
// Shift feature: the audit "Generate QA report" employee list filters by the Shift
// dropdown, and the management (Team) list exposes a shift selector that calls the
// set-shift endpoint. Unapproved and no-shift employees behave correctly.
const fs = require('fs');
const vm = require('vm');
const assert = require('assert/strict');
const code = fs.readFileSync(require('path').join(__dirname, '../admin.js'), 'utf8');

const start = code.indexOf('function populateReportEmployee(');
const end = code.indexOf('\nconst today=', start);
assert(start >= 0 && end > start, 'populateReportEmployee present');

function mkSelect() { const opts = []; return { value: '', options: opts, replaceChildren() { opts.length = 0; }, append(o) { opts.push(o); } }; }
const reportEmp = mkSelect();
const reportShift = { value: '' };
const sandbox = {
  $: id => (id === 'report-employee' ? reportEmp : (id === 'report-shift' ? reportShift : null)),
  e: (_tag, text) => ({ textContent: text, value: '' }),
  formatId: u => String(u.employee_code || u.id),
  employees: [
    { id: 1, name: 'Alice', employee_code: '010', approved: true, shift: 'morning' },
    { id: 2, name: 'Bob', employee_code: '011', approved: true, shift: 'evening' },
    { id: 3, name: 'Cara', employee_code: '012', approved: true, shift: null },
    { id: 4, name: 'Dan', employee_code: '013', approved: false, shift: 'morning' },
  ],
};
vm.runInNewContext(code.slice(start, end) + '\nthis.pop=populateReportEmployee;', sandbox);

// All shifts -> approved only (Alice, Bob, Cara); unapproved Dan excluded.
reportShift.value = ''; sandbox.pop();
assert.deepEqual(reportEmp.options.map(o => o.value), [1, 2, 3], 'all-shifts shows approved employees only');
// Morning -> only approved morning employees.
reportShift.value = 'morning'; sandbox.pop();
assert.deepEqual(reportEmp.options.map(o => o.value), [1], 'morning filter -> Alice only');
// Evening -> only Bob.
reportShift.value = 'evening'; sandbox.pop();
assert.deepEqual(reportEmp.options.map(o => o.value), [2], 'evening filter -> Bob only');

// Management list wires the shift selector to the set-shift endpoint, and shows shift.
assert(/\/admin\/employees\/\$\{user\.id\}\/shift/.test(code), 'team list calls the set-shift endpoint');
assert(code.includes("e('select','','team-shift')"), 'team list builds a shift selector');
assert(code.includes('Shift: ${user.shift?user.shift:') , 'team list shows the current shift');
assert(code.includes("populateReportEmployee();"), 'loadEmployees refreshes the shift-filtered audit list');

console.log('PASS shift: audit list filters by shift; management assigns shift via endpoint');

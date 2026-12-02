# FDO Validator

A browser-based and programmatic validator for FAIR Digital Objects (FDOs), based on the FDO Architecture Specification. The current implementation supports Handle-based FDOs and provides a shared JavaScript validation engine, a web user interface, a local command-line interface and an automated regression test suite.

**Web interface:** [fairdo.org/validator](https://fairdo.org/validator/)

## 1. Motivation and objectives

FAIR Digital Objects aim to enable predictable, machine-actionable access to digital objects and their associated information. A persistent identifier (PID) provides an entry point to an FDO record, whose attributes, types and profiles support automated interpretation and processing.

The FDO Validator checks whether a PID-identified FDO record satisfies the structural and attribute-level requirements expressed by its referenced profiles and attribute definitions. It resolves these definitions dynamically rather than relying exclusively on a fixed, application-specific schema.

The software supports the practical evaluation of the FDO Architecture Specification, the development of interoperable FDO implementations and experimentation within an FDO testbed. Its objectives are to:

- resolve PID records and map them to a common FDO record representation;
- check the presence of mandatory FDO attributes;
- resolve profiles, inherited profiles and attribute definitions;
- validate attribute cardinalities and values against registered rules;
- provide human-readable and machine-readable diagnostic reports;
- support repeatable regression testing using registered positive and negative test records;
- provide an extensible architecture for additional FDO implementations.

The validator is a development and testing tool. A successful result indicates that the record satisfies the checks currently implemented; it is not a certification of complete FDO specification conformance or of compliance with all FAIR principles.

## 2. Architecture

The web interface and local scripts share the same validation engine. The generic engine is separated from provider-specific PID retrieval and normalization through a resolver and adapter interface.

```mermaid
flowchart TD
    UI[Web interface] --> API[Public JavaScript library]
    CLI[Local command-line script] --> API
    TEST[Regression test suite] --> API
    API --> CORE[Generic FDO validation engine]
    CORE --> REG[Resolver registry]
    REG --> HANDLE[Handle adapter]
    HANDLE --> REST[Handle REST API]
```

The resolver registry selects a resolver that accepts the supplied identifier. The Handle adapter retrieves the PID record from the Handle REST API and maps it to the canonical record model. The generic engine uses the resolver for all instance, profile, parent-profile and attribute-definition retrieval. This separation is intended to facilitate future Nanopublication and RO-Crate integrations; neither is implemented in the current release.

### Canonical record model

```javascript
{
  id: "<canonical PID>",
  attributes: [
    { typeId: "<attribute-definition PID>", value: "<value>" }
  ],
  rawRecord: /* optional provider-specific record */
}
```

The identifier must match the requested canonical PID. Attributes are represented as an array, preserving repeated occurrences. Each entry has a non-empty `typeId` and a `value` property. Values may be strings, numbers, booleans, objects, arrays or null. The optional `rawRecord` is retained for diagnostics, not semantic validation.

### Adapter and resolver interfaces

An adapter provides `canonicalizePid(input)`, asynchronous `fetchRecord(canonicalPid)` and `normalizeRecord(canonicalPid, providerRecord)`. Optional `name` and `activityLabel` properties describe the implementation. Retrieval corresponds to [S-2], while normalization corresponds to [S-3].

The generic resolver exposes `canonicalizePid(pid)` and asynchronous `resolve(pid)`. The registry requires unambiguous routing: it rejects identifiers accepted by no resolver or by multiple resolvers. Resolved records are cached within the resolver. The default public validation function creates a fresh resolver for each call.

## 3. Repository structure

```text
fdo-validator/
├── README.md
├── LICENSE                 # Once selected
├── .gitignore
├── src/
│   ├── validator.js
│   ├── validator-api.mjs
│   └── adapters/
│       └── handle-adapter.js
├── web/
│   ├── index.html
│   ├── static/css/styles.css
│   └── validator-ui.mjs
├── cli/
│   └── test.mjs
└── tests/
    ├── test-suite.mjs
    ├── test-cases.json
    ├── input/
    │   ├── compliant-pids.batch
    │   ├── non-compliant-pids.batch
    └── results/
```

`src/` contains the shared library and implementation-specific adapters. `web/` contains the browser interface, `cli/` the single-PID command-line tool, and `tests/` the regression runner and matrix. `tests/input/` holds the Handle creation batch files, organized by batch; `tests/results/` is intended for generated reports. The runner reads the matrix, not the creation batch files. Do not commit private keys or machine-specific authentication paths in the batch files.

### Import paths after reorganizing

The following changes are required when moving the original flat package into this layout:

| File | Required relative import |
| --- | --- |
| `src/validator-api.mjs` | `./adapters/handle-adapter.js` (core import `./validator.js` remains unchanged) |
| `web/validator-ui.mjs` | `../src/validator-api.mjs` |
| `cli/test.mjs` | `../src/validator-api.mjs` |
| `tests/test-suite.mjs` | `../src/validator-api.mjs` |

The HTML module reference and stylesheet reference remain unchanged because the three web files stay together. The test matrix lookup `new URL('./test-cases.json', import.meta.url)` also remains unchanged. These path adjustments are required in the software; moving files alone is insufficient.

## 4. Specification coverage

The code includes traceability markers for [S-2] through [S-8] of the FDO Architecture Specification (30 October 2026 edition, sections 5.3–5.9). The following table distinguishes implemented behaviour from outstanding functionality and reporting requirements.

| Step | Current functionality | Outstanding requirements |
| --- | --- | --- |
| [S-2] Resolution of PIDs (§5.3) | Resolver selection and PID-record retrieval through the Handle REST API. | Multiple-resolver `try_all` behaviour and separate per-resolver results. |
| [S-3] Parsing the PID Record into FDO Attributes (§5.4) | Mapping Handle values to the canonical record model and checking its structure. | Adapters for additional implementations. |
| [S-4] Locating Mandatory Attributes (§5.5) | Checks for the presence of the mandatory Type, Profile and Data attributes in the record. | Separate specification-defined status codes for combinations of missing attributes. |
| [S-5] FDO Types Inspection (§5.6) | Not implemented. | Client-defined expected types and `ACCEPT_ANY`, `EXACT_MATCH`, `DERIVED_MATCH` modes. |
| [S-6] FDO Profiles Inspection (§5.7) | Resolution and inspection of referenced profiles and their inheritance. | Client-specific profile selection and matching. |
| [S-7] FDO Profiles Validation (§5.8) | Attribute cardinality, inherited requirements, local refinements and restrictions on additional attributes. | Complete specification-defined per-profile result objects. |
| [S-8] FDO Attributes Validation (§5.9) | Attribute-definition retrieval and supported value-validation mechanisms. | External vocabulary term validation, complete specification-defined result statuses and independent value checks when cardinality fails. |

The current mandatory-attribute check recognizes `/Type`, `/Profile` and `/Data` suffixes rather than requiring a specific Core namespace. Profile-specific attribute requirements are evaluated separately under [S-7]. Existing coverage labels in the UI and core metadata describe the completeness of the specification step, including its reporting requirements, rather than the absence of all functionality in that step.

### Attribute validation mechanisms

The engine supports primitive datatype checks (including string, integer, number and boolean), regular expressions, whitelists, blacklists, numeric intervals, attribute references, profile references, unions and inline combinations. Multiple validation mechanisms can be evaluated using `allof` or `anyof`. Attributes without a specialized validation mechanism currently fall back to a string check.

Vocabulary-reference handling resolves imported vocabulary PIDs but does not execute external `SPARQL_Check` term validation. A warning is emitted. A successful vocabulary-reference check therefore does not establish vocabulary membership.

## 5. Web user interface

### Deployment

Upload the `web/` and `src/` directories, preserving their relative positions:

```text
fairdo.org/validator/
├── index.html
├── static
    └── css
        └── styles.css
├── validator-ui.mjs
├── validator.js
├── validator-api.mjs
└── adapters/
    └── handle-adapter.js
```

### Interactive validation

1. Open <https://fairdo.org/validator/>.
2. Enter a Handle in `prefix/suffix` form, for example `21.11101/TEST-C-S4-001`.
3. Select **Validate identifier** or press Enter.
4. Review the status, metrics, errors, warnings and attribute checks.
5. Expand **Full JSON validation report** or **Resolved metadata record** for detailed diagnostics.

### Direct validation links

A PID may be supplied as a URL query parameter to trigger automatic validation:

```text
https://fairdo.org/validator/?pid=21.11101/TEST-C-S4-001
```

Use `format=json` to display the JSON report instead of the graphical interface:

```text
https://fairdo.org/validator/?pid=21.11101/TEST-C-S4-001&format=json
```

When constructing links programmatically, URL-encode the PID query parameter. JSON mode displays browser-generated JSON text in an HTML document. It is **not a REST API**: requesting the URL with `curl` or an HTTP client that does not execute JavaScript retrieves the static HTML, not the validation report. Use the local command-line interface or JavaScript library for programmatic validation.

## 6. Local command-line validation

### Requirements

- Node.js 22 or newer is recommended.
- Internet access to `https://hdl.handle.net/api/handles` is required for live validation.
- No additional npm dependencies or installation step are required.

Clone or download the repository, open a terminal in its directory and check the Node.js installation:

```bash
node --version
```

Validate a single FDO:

```bash
node cli/test.mjs 21.11101/TEST-C-S4-001
```

The script prints the JSON validation report to standard output. Save it to a file if needed:

```bash
node cli/test.mjs 21.11101/TEST-C-S4-001 > report.json
```

Examples of negative tests:

```bash
node cli/test.mjs 21.11101/TEST-NC-S4-001
node cli/test.mjs 21.11101/TEST-NC-S2-001
```

The first record lacks the mandatory Type attribute. The second PID is deliberately unregistered and must remain so.

| Exit code | Meaning |
| --- | --- |
| `0` | Validation completed with a valid result. |
| `1` | Validation completed with an invalid result. |
| `2` | Validation could not be completed, or the PID argument was omitted. |

For an exception during validation, the command-line wrapper returns a JSON object with `identifier`, `result: "not_completed"` and `error`. Missing arguments produce a usage message on standard error.

## 7. JavaScript library integration

The public interface is provided by `validator-api.mjs`, which imports the generic engine and Handle adapter. It can be used from a local Node.js ES module or a browser module. The library itself does not depend on the HTML interface.

```javascript
import { validateFDO } from './src/validator-api.mjs';

try {
    const report = await validateFDO('21.11101/TEST-C-S4-001');
    console.log(JSON.stringify(report, null, 2));
} catch (error) {
    console.error('Validation could not be completed:', error.message);
}
```

Save this example as an `.mjs` file in the repository directory and run it using `node`.

| Export | Behaviour |
| --- | --- |
| `validateFDO(pid)` | Returns a Promise resolving to the validation report. |
| `validateFDOWithRecord(pid, resolver?)` | Returns a Promise resolving to `{ report, rawInstance }`. Accepts an optional resolver. |
| `createHandleResolver()` | Creates a resolver registry configured with the Handle adapter. |

Invalid FDO records normally produce a report with `result: "invalid"`. Invalid input or failure to resolve the initial PID can reject the Promise; callers must handle exceptions. The library does not automatically wrap exceptions in the command-line `not_completed` format.

Example with the original provider record:

```javascript
import { validateFDOWithRecord } from './src/validator-api.mjs';

const { report, rawInstance } = await validateFDOWithRecord(
    '21.11101/TEST-C-S4-001'
);
console.log(report.result);
console.log(rawInstance);
```

The lower-level `globalThis.FDOValidatorCore` exposes `version`, `specificationSteps`, `createResolver(adapter)`, `createResolverRegistry(resolvers)`, `createValidator(resolver)` and `ValidationError`. `globalThis.FDOHandleAdapter` exposes `parseHandlePid` and `createAdapter`. These interfaces support adapter development and integration testing.

## 8. Validation reports

The report is shared by the UI and local library. Its top-level fields are:

| Field | Description |
| --- | --- |
| `identifier` | Canonical PID of the validated record. |
| `result` | `valid` or `invalid`, based on whether validation errors were collected. |
| `namespaces` | Project namespace information. |
| `profiles` | Resolved profiles, names and inheritance information. |
| `attribute_checks` | Attribute cardinality and value-check results. |
| `additional_attributes_denied` | Whether additional attributes are prohibited by the resolved profiles. |
| `errors` | Validation errors. |
| `warnings` | Non-fatal diagnostic messages. |
| `resolved_identifiers` | Identifiers recorded in the resolver cache. |
| `resolver` | Resolver name. |

Attribute checks include the attribute PID, cardinality, occurrence count and cardinality result, together with value-validation information where applicable. Warnings alone do not make a report invalid. The report is the current implementation's diagnostic representation, not yet the complete normative result structure of the FDO Architecture Specification.

## 9. Automated regression testing

The regression suite executes the same library used by the web interface against live Handle records. It is intended to detect changes in validation behaviour as the software evolves.

### Test data

The Handle creation batches are stored under `tests/input/`. The current matrix contains 51 cases from test batches 01–04: 22 positive cases and 29 negative cases. The test infrastructure consists of 68 registered Handles (50 test records and 18 supporting profile/attribute-definition records), plus one deliberately unregistered test PID. Supporting records are dependencies, not separate cases in the current regression matrix.

All test-suite PIDs use the namespace `21.11101`. The records must remain available and their definitions unchanged for reproducible regression testing. Do not register deliberately unresolved PIDs or change shared definitions without reviewing the affected tests.

| Step | Positive | Negative | Total |
| --- | ---: | ---: | ---: |
| S-2 | 0 | 1 | 1 |
| S-3 | 1 | 1 | 2 |
| S-4 | 2 | 7 | 9 |
| S-5 | 0 | 0 | 0 |
| S-6 | 0 | 1 | 1 |
| S-7 | 4 | 5 | 9 |
| S-8 | 15 | 14 | 29 |
| **Total** | **22** | **29** | **51** |

The S-3 negative case is a conventional Handle record without FDO attributes. It can be parsed successfully and subsequently rejected by the mandatory-attribute check; its classification in the test matrix does not imply a parsing exception.

### Running tests

```bash
# Run the complete suite
node tests/test-suite.mjs

# Run cases assigned to a specification step
node tests/test-suite.mjs --step S-8

# Run a single case
node tests/test-suite.mjs --pid 21.11101/TEST-C-S4-001

# Write results to a custom file
node tests/test-suite.mjs --output tests/results/regression-01.json
```

The `--step` and `--pid` options filter the test matrix; they do not restrict which validation algorithms execute for a selected PID. They may be combined. Tests execute sequentially, with a fresh default resolver for each case. Runtime depends on network conditions and the number of referenced records.

### Test definitions

`tests/test-cases.json` is an array of test definitions. Each entry includes `pid`, `step`, `description` and `expected`. Additional fields identify the intended error or attribute where required by the assertion.

```json
[
  {
    "pid": "21.11101/TEST-C-S4-001",
    "step": "S-4",
    "description": "Mandatory attributes present",
    "expected": "valid"
  },
  {
    "pid": "21.11101/TEST-NC-S4-001",
    "step": "S-4",
    "description": "Missing Type",
    "expected": "invalid",
    "missing": ["Type"]
  }
]
```

The runner evaluates positive cases using the result and absence of errors. Negative cases are checked using their intended failure conditions, including missing mandatory attributes, cardinality failures, attribute-value failures and expected unresolved references. A deliberately unregistered initial PID is checked against Handle response code 100. The runner rejects several recognized infrastructure-error patterns rather than counting them as expected negative outcomes. Assertions depend partly on current diagnostic message text; changes in wording may require corresponding updates to the test matrix or runner.

### Results

The runner prints PASS/FAIL for each case, execution duration, a summary by specification step and overall totals. It writes `test-results.json` by default (or the path supplied with `--output`). The default output path is relative to the working directory (the repository root in these examples). To store reports in `tests/results/`, create that directory if necessary and use `--output tests/results/test-results.json`. The file contains `timestamp`, `summary`, `byStep` and `results`, including each test definition, `passed`, `durationMs`, the validation `report` and any caught `error`.

| Exit code | Meaning |
| --- | --- |
| `0` | All selected tests passed. |
| `1` | One or more selected tests failed. |
| `2` | No test cases matched the selection. |

Unexpected runtime or file-system errors may also terminate the process unsuccessfully. A passing negative test means the expected rejection was observed, not that the negative FDO is valid.

### Adding a regression case

1. Identify the specification requirement and intended behaviour.
2. Create a test record in the designated test namespace, or reserve an intentionally unregistered PID for a resolution failure.
3. Add a unique test entry to `tests/test-cases.json`, including an assertion for the intended failure reason where applicable.
4. Run the individual test, then the complete suite.
5. Review the detailed reports before accepting changes to expected outcomes.

## 10. Current limitations and troubleshooting

- **Handle-only support:** PIDMR discovery is disabled. The current adapter accepts a restricted `prefix/suffix` syntax, not arbitrary PID URLs or all possible Handle suffixes.
- **External services:** the adapter uses the public Handle REST API with a 20-second timeout per request. Network errors, missing dependencies and browser CORS restrictions can prevent validation.
- **Static hosting:** there is no server-side REST endpoint. The browser JSON mode is a presentation mode only.
- **Specification coverage:** type matching, client-specific profile matching, vocabulary term validation and complete normative status reporting remain outstanding. Data-content validation and certification of FAIR compliance are outside the current scope.
- **Regression reproducibility:** live tests depend on mutable remote records and service availability. Error-message-based assertions can be sensitive to wording changes.



const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const labFields = [
  ["Na", "na"], ["K", "k"], ["Cl", "cl"], ["HCO3", "hco3"],
  ["BUN", "bun"], ["Cr", "cr"], ["Gluc", "gluc"], ["Ca", "ca"],
  ["Mg", "mg"], ["PO4", "po4"], ["WBC", "wbc"], ["Hgb", "hgb"],
  ["Hct", "hct"], ["Plts", "plts"]
];

function extractBetween(startMarker, endMarker) {
  const start = html.indexOf(startMarker);
  const end = html.indexOf(endMarker, start);
  assert.notEqual(start, -1, `Missing source marker: ${startMarker}`);
  assert.notEqual(end, -1, `Missing source marker: ${endMarker}`);
  return html.slice(start, end);
}

const labParserSource = extractBetween(
  "    const emrLabAliases = new Map([",
  "    const imagingTitlePrefixes = ["
);
const createLabParser = new Function(
  "preRoundsLabFields",
  "isImagingMicroTitle",
  "window",
  `${labParserSource}\nreturn { parseEmrLabs, parseCustomLabAliases, customEmrLabAliases, parseLabReferenceRange, labRangeFlag };`
);
const labs = createLabParser(labFields, () => false, {});

const progressSource = extractBetween(
  "    const preRoundsProgressSections = [",
  "    const emrLabAliases = new Map(["
);
const createProgress = new Function(
  "preRoundsLabFields",
  "preRoundsFieldValue",
  `${progressSource}\nreturn preRoundsSectionProgress;`
);
const getPreRoundsProgress = createProgress(labFields, (card, field) => card[field] || "");

const imagingParserSource = extractBetween(
  "    const imagingTitlePrefixes = [",
  "    function applyEmrLabs(card)"
);
const parseImagingMicro = new Function(`${imagingParserSource}\nreturn parseImagingMicro;`)();

test("Exam and ROS note previews remain floating at the lower right", () => {
  const floatingPreviewRule = html.match(/#exam-note-panel \.preview, #ros-panel \.preview \{([^}]+)\}/);

  assert.ok(floatingPreviewRule);
  assert.match(floatingPreviewRule[1], /position:\s*fixed/);
  assert.match(floatingPreviewRule[1], /right:\s*14px/);
  assert.match(floatingPreviewRule[1], /bottom:\s*14px/);
  assert.doesNotMatch(
    html,
    /#exam-note-panel \.preview,\s*#ros-panel \.preview\s*\{[^}]*position:\s*(?:sticky|relative)/
  );
  assert.doesNotMatch(html, /grid-template-columns:\s*180px minmax\(0, 1fr\) (?:380px|610px)/);
  assert.match(html, /#exam-note-panel:not\(\[hidden\]\) \.preview,\s*#ros-panel:not\(\[hidden\]\) \.preview \{ position: static;/);
});

test("pre-rounds template marks identity and vital fields for compact grid layout", () => {
  const templateStart = html.indexOf('<template id="pre-rounds-patient-template">');
  const templateEnd = html.indexOf("</template>", templateStart);
  const template = html.slice(templateStart, templateEnd);

  assert.match(template, /class="pre-rounds-field pr-name"><label>Name/);
  assert.match(template, /class="pre-rounds-field pr-room"><label>Room #/);
  assert.match(template, /class="pre-rounds-field pr-dx"><label>Primary Dx/);
  assert.equal((template.match(/class="pre-rounds-field pr-vital"/g) || []).length, 5);
  assert.match(html, /#pre-rounds-panel \.pre-rounds-field\.pr-name \{ grid-column: 1 \/ span 4; \}/);
  assert.match(html, /#pre-rounds-panel \.pre-rounds-field\.pr-room \{ grid-column: 5 \/ span 2; \}/);
  assert.match(html, /#pre-rounds-panel \.pre-rounds-field\.pr-dx \{ grid-column: 7 \/ span 4; \}/);
});

test("patient selector progress marks the sections that actually contain data", () => {
  const sections = getPreRoundsProgress({ room: "12", hgb: "13.2", assessment: "Monitor overnight." });

  assert.deepEqual(
    sections.filter((section) => section.complete).map((section) => section.label),
    ["Room", "Labs", "Assessment & Plan"]
  );
});

test("parses standard lab results and source reference ranges", () => {
  const result = labs.parseEmrLabs([
    "Sodium: 129 mmol/L (135 - 145)",
    "WBC: 15 K/uL (< 11)",
    "Creatinine: 0.4 mg/dL (≥ 0.6)"
  ].join("\n"));

  assert.equal(result.parsed.get("na"), "129");
  assert.equal(result.parsed.get("wbc"), "15");
  assert.deepEqual(result.referenceRanges.get("na"), [135, 145]);
  assert.deepEqual(result.referenceRanges.get("wbc"), [Number.NEGATIVE_INFINITY, 11, false, true]);
  assert.deepEqual(result.referenceRanges.get("cr"), [0.6, Number.POSITIVE_INFINITY, false, false]);
  assert.equal(labs.labRangeFlag("129", result.referenceRanges.get("na")), "lo");
  assert.equal(labs.labRangeFlag("140", result.referenceRanges.get("na")), "");
  assert.equal(labs.labRangeFlag("15", result.referenceRanges.get("wbc")), "hi");
  assert.equal(labs.labRangeFlag("11", result.referenceRanges.get("wbc")), "hi");
  assert.equal(labs.labRangeFlag("0.4", result.referenceRanges.get("cr")), "lo");
});

test("parses reference ranges from delimited lab exports", () => {
  const result = labs.parseEmrLabs(
    "Test Name,Result,Units,Reference Range\nSodium,129,mmol/L,135 - 145\nPotassium,5.8,mmol/L,3.5 - 5.1"
  );

  assert.equal(result.parsed.get("na"), "129");
  assert.equal(result.parsed.get("k"), "5.8");
  assert.deepEqual(result.referenceRanges.get("k"), [3.5, 5.1]);
});

test("validates configurable aliases and applies custom mappings", () => {
  const configured = labs.parseCustomLabAliases("Serum sodium = na\n# local name\nLocal potassium = k");
  assert.deepEqual(configured.errors, []);
  labs.customEmrLabAliases.clear();
  configured.aliases.forEach((field, alias) => labs.customEmrLabAliases.set(alias, field));

  const result = labs.parseEmrLabs("Serum sodium: 131 mmol/L (135-145)\nLocal potassium: 4.1 mmol/L (3.5-5.1)");
  assert.equal(result.parsed.get("na"), "131");
  assert.equal(result.parsed.get("k"), "4.1");
  assert.deepEqual(labs.parseCustomLabAliases("Alias = nonexistent").errors.length, 1);

  const override = labs.parseCustomLabAliases("Sodium = k");
  labs.customEmrLabAliases.clear();
  override.aliases.forEach((field, alias) => labs.customEmrLabAliases.set(alias, field));
  const overridden = labs.parseEmrLabs("Sodium: 4.2 (3.5-5.1)");
  assert.equal(overridden.parsed.has("na"), false);
  assert.equal(overridden.parsed.get("k"), "4.2");
  labs.customEmrLabAliases.clear();
});

test("preserves full urinalysis text", () => {
  const [report] = parseImagingMicro([
    "Urinalysis",
    "Leukocyte esterase: 2+",
    "Nitrite: Negative",
    "WBC: 20-50 /hpf",
    "Bacteria: Moderate",
    "Microscopic comment: Rare amorphous material."
  ].join("\n"));

  assert.equal(report.title, "Urinalysis");
  assert.equal(report.recognized, true);
  assert.equal(report.urinalysis.length, 4);
  assert.deepEqual(
    report.urinalysis.map(({ test, result, unit }) => [test, result, unit]),
    [
      ["Leukocyte esterase", "2+", ""],
      ["Nitrite", "Negative", ""],
      ["WBC", "20-50", "/hpf"],
      ["Bacteria", "Moderate", ""]
    ]
  );
  assert.match(report.summary, /Rare amorphous material/);
});

test("formats instrument urinalysis rows and reference ranges as table data", () => {
  const [report] = parseImagingMicro([
    " GLUCOSE-iQ                          Negative     mg/dL       Ref: Negative",
    " PROTEIN-iQ                          Negative     mg/dL       Ref: Negative",
    " BILIRUBIN-iQ                        Negative                 Ref: Negative",
    " UROBILINOGEN-iQ                         <2.0     mg/dL          Ref: < 2.0",
    " pH-iQ                                    5.5                     5.0 - 8.0",
    " BLOOD-iQ                            Negative                 Ref: Negative",
    " KETONE-iQ                                 40 H   mg/dL       Ref: Negative",
    " NITRITE-iQ                          Negative                 Ref: Negative",
    " LEUKOCYTES-iQ                       Negative     Leu/uL      Ref: Negative",
    " CLARITY-iQ                             Clear                    Ref: Clear",
    " SPECIFIC GRAVITY-iQ                    1.019                 1.005 - 1.030",
    " COLOR-iQ                              Yellow                 Ref: <=Yellow"
  ].join("\n"));

  assert.equal(report.title, "Urinalysis");
  assert.equal(report.urinalysis.length, 12);
  assert.deepEqual(report.urinalysis[0], {
    test: "GLUCOSE-iQ",
    result: "Negative",
    unit: "mg/dL",
    referenceRange: "Negative"
  });
  assert.deepEqual(report.urinalysis[3], {
    test: "UROBILINOGEN-iQ",
    result: "<2.0",
    unit: "mg/dL",
    referenceRange: "< 2.0"
  });
  assert.deepEqual(report.urinalysis[4], {
    test: "pH-iQ",
    result: "5.5",
    unit: "",
    referenceRange: "5.0 - 8.0"
  });
  assert.deepEqual(report.urinalysis[6], {
    test: "KETONE-iQ",
    result: "40 H",
    unit: "mg/dL",
    referenceRange: "Negative"
  });
  assert.deepEqual(report.urinalysis[10], {
    test: "SPECIFIC GRAVITY-iQ",
    result: "1.019",
    unit: "",
    referenceRange: "1.005 - 1.030"
  });
  assert.equal(report.urinalysis[8].unit, "Leu/uL");
  assert.deepEqual(report.urinalysis[11], {
    test: "COLOR-iQ",
    result: "Yellow",
    unit: "",
    referenceRange: "<=Yellow"
  });
});

test("summarizes imaging and suppresses case-insensitive duplicate findings", () => {
  const [report] = parseImagingMicro([
    "CT Chest",
    "Impression:",
    "Stable pulmonary nodule.",
    "stable pulmonary nodule."
  ].join("\n"));

  assert.equal(report.title, "CT Chest");
  assert.equal(report.summary, "Stable pulmonary nodule.");
});

test("extracts susceptibility results from culture reports", () => {
  const [report] = parseImagingMicro([
    "Urine Culture",
    "Organism 1: Escherichia coli",
    "Antibiotic\tInterpretation\tMIC",
    "Nitrofurantoin\tS\t<=16"
  ].join("\n"));

  assert.equal(report.susceptibility.length, 1);
  assert.equal(report.susceptibility[0].antibiotic, "Nitrofurantoin");
  assert.equal(report.susceptibility[0].interpretation, "S");
  assert.equal(report.susceptibility[0].mic, "<=16");
});

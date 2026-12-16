// Fastest Nested JSON Flattener to Dotted CSV (Node, stdlib only).
//
// Reads the single /input/<id>.in file: a JSON array of
// objects. Nested plain objects flatten to dotted column
// names, arrays stay compact JSON text, null and missing
// fields are empty cells, columns sort in JavaScript's
// default string order (UTF-16 code units), and the CSV
// uses LF ends with quoting only where a field holds a
// comma, a quote, an LF or a CR. Writes /output/<id>.out.
//
// Speed choices, measured against plainer designs on
// practice-shaped data (dense records and a wide sparse
// table):
//
// 1. JSON.parse does the decoding; a hand scanner over
//    the text was slower in the brief's own timings and
//    in mine.
// 2. Column paths live in a trie keyed by single key
//    segments, so a repeated path costs one Map lookup
//    per segment instead of building the dotted string
//    and hashing it for every cell. The dotted name is
//    built once, when a path is first seen. A key that
//    itself contains a dot resolves through a side map
//    by full name, so {"a.b": 1} and {"a": {"b": 2}}
//    land in the same column, as the rules require;
//    trie nodes register in that map too, so whichever
//    form arrives first, the other finds it.
// 3. Each row is a flat [columnIndex, cell, ...] array.
//    No per-row object, so __proto__ and constructor
//    columns need no special casing, and sparse rows
//    stay small.
// 4. Cells are converted once, while flattening: strings
//    quoted only if needed, numbers and booleans via
//    String (identical to JSON.stringify for finite
//    numbers), arrays via JSON.stringify then quoting,
//    null to the empty cell that still names its column.
// 5. Output rows: dense rows fill a cells array and
//    join; sparse rows sort their few pairs by final
//    column position and emit comma runs, which beats
//    allocating and joining a mostly-empty array on the
//    wide-table shape.
//
// Revised once during writing: the first version kept a
// null-prototype object per row and looked every column
// up in it; on the wide sparse shape that was about
// twice as slow as the pair list, so it went.
//
// --selftest runs the brief's sample and the edge cases
// (empty input, fieldless rows, dotted keys, quoting).
// It does not run in grading.

import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';

const NEEDS_QUOTE = /[",\n\r]/;

function quote(text) {
  return NEEDS_QUOTE.test(text)
    ? '"' + text.replace(/"/g, '""') + '"'
    : text;
}

function cellText(value) {
  if (value === null) return '';
  const kind = typeof value;
  if (kind === 'string') return quote(value);
  if (kind === 'object') return quote(JSON.stringify(value));
  return String(value);
}

export function flattenToCsv(text) {
  const rowsIn = JSON.parse(text);
  const columnNames = [];
  const byFullName = new Map();
  const root = { children: new Map(), index: -1, name: '' };
  const rows = new Array(rowsIn.length);

  const walk = (obj, node, pairs) => {
    for (const key in obj) {
      const value = obj[key];
      let child;
      if (key.indexOf('.') >= 0) {
        const name = node.name ? node.name + '.' + key : key;
        child = byFullName.get(name);
        if (!child) {
          child = { children: new Map(), index: -1, name };
          byFullName.set(name, child);
        }
      } else {
        child = node.children.get(key);
        if (!child) {
          const name = node.name ? node.name + '.' + key : key;
          child = byFullName.get(name);
          if (!child) {
            child = { children: new Map(), index: -1, name };
            byFullName.set(name, child);
          }
          node.children.set(key, child);
        }
      }
      if (value !== null && typeof value === 'object'
          && !Array.isArray(value)) {
        walk(value, child, pairs);
      } else {
        if (child.index < 0) {
          child.index = columnNames.length;
          columnNames.push(child.name);
        }
        pairs.push(child.index, cellText(value));
      }
    }
  };

  for (let i = 0; i < rowsIn.length; i++) {
    const pairs = [];
    rows[i] = pairs;
    walk(rowsIn[i], root, pairs);
  }

  const order = columnNames.map((_, i) => i)
    .sort((a, b) => (columnNames[a] < columnNames[b] ? -1 : 1));
  const columns = order.map((i) => columnNames[i]);
  const position = new Array(columns.length);
  for (let j = 0; j < order.length; j++) position[order[j]] = j;

  const lines = new Array(rows.length + 1);
  lines[0] = columns.map(quote).join(',');
  for (let i = 0; i < rows.length; i++) {
    const pairs = rows[i];
    if (pairs.length < columns.length) {
      const items = [];
      for (let k = 0; k < pairs.length; k += 2) {
        items.push([position[pairs[k]], pairs[k + 1]]);
      }
      items.sort((a, b) => a[0] - b[0]);
      if (items.length === 0) {
        lines[i + 1] = columns.length
          ? ','.repeat(columns.length - 1) : '';
        continue;
      }
      let line = '';
      let next = 0;
      for (const [pos, val] of items) {
        line += ','.repeat(pos - next + (next ? 1 : 0)) + val;
        next = pos + 1;
      }
      line += ','.repeat(columns.length - next);
      lines[i + 1] = line;
    } else {
      const cells = new Array(columns.length).fill('');
      for (let k = 0; k < pairs.length; k += 2) {
        cells[position[pairs[k]]] = pairs[k + 1];
      }
      lines[i + 1] = cells.join(',');
    }
  }
  return lines.join('\n') + '\n';
}

function selftest() {
  const check = (got, want, label) => {
    if (got !== want) {
      throw new Error(label + ': got ' + JSON.stringify(got)
        + ' want ' + JSON.stringify(want));
    }
  };
  const sample = '[{"id":1,"user":{"name":"Ada","age":30}},'
    + '{"id":2,"user":{"name":"Bob, Jr."},"active":true}]';
  const want = 'active,id,user.age,user.name\n'
    + ',1,30,Ada\ntrue,2,,"Bob, Jr."\n';
  check(flattenToCsv(sample), want, 'sample');
  check(flattenToCsv('[]'), '\n', 'empty');
  check(flattenToCsv('[{},{"a":{},"b":{"c":{}}}]'), '\n\n\n', 'fieldless');
  check(flattenToCsv('[{"a.b":1},{"a":{"b":2}}]'), 'a.b\n1\n2\n', 'dotted key shares column');
  check(flattenToCsv('[{"__proto__":1,"x":null,"y":[1,"a,b"]}]'), '__proto__,x,y\n1,,"[1,""a,b""]"\n', 'proto, null, array');
  check(flattenToCsv('[{"s":" pad ","t":"a\\rb"}]'), 's,t\n pad ,"a\rb"\n', 'padding unquoted, CR quoted');
  console.log('selftest ok');
}

function main() {
  if (process.argv.includes('--selftest')) {
    selftest();
    return;
  }
  const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  let names = [];
  try {
    names = readdirSync(inDir).filter((f) => f.endsWith('.in')).sort();
  } catch {
    names = [];
  }
  let text;
  let outName;
  if (names.length) {
    text = readFileSync(inDir + '/' + names[0], 'utf8');
    outName = names[0].slice(0, -3) + '.out';
  } else {
    text = readFileSync(0, 'utf8');
    outName = 'stdin.out';
  }
  mkdirSync(outDir, { recursive: true });
  writeFileSync(outDir + '/' + outName, flattenToCsv(text));
}

main();

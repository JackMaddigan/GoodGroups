// Turns source text into a tree of lines, based on indentation.
// It knows nothing about what the lines mean.
export function parseTree(source) {
  const root = { line: 0, text: '', children: [] };
  // Path from the root to the previous line
  const stack = [{ indent: -1, node: root }];

  source.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    // Strip // comments, whole-line or trailing
    const text = raw.replace(/(^|\s)\/\/.*$/, '').trim();
    if (!text) return;

    const whitespace = raw.match(/^\s*/)[0];
    if (whitespace.includes('\t')) {
      throw new Error(`Line ${line}: indent with spaces, not tabs`);
    }
    const indent = whitespace.length;

    // Close every block indented at least as far as this line
    let closed;
    while (stack.at(-1).indent >= indent) closed = stack.pop();

    // A dedent must line up with an earlier sibling
    if (closed && closed.indent !== indent) {
      throw new Error(`Line ${line}: indentation doesn't match any block`);
    }
    if (stack.length === 1 && indent > 0) {
      throw new Error(`Line ${line}: unexpected indentation`);
    }

    const node = { line, text, children: [] };
    stack.at(-1).node.children.push(node);
    stack.push({ indent, node });
  });

  return root.children;
}

"""Minimal reader for plain-text pg_dump files: yields SQL statements and COPY data blocks."""
import re

COPY_RE = re.compile(r"^COPY\s+(\S+)\s+\((.*)\)\s+FROM\s+stdin;$", re.S)
DOLLAR_TAG_RE = re.compile(r"\$[A-Za-z_][A-Za-z_0-9]*\$|\$\$")
COPY_ESCAPES = {"b": "\b", "f": "\f", "n": "\n", "r": "\r", "t": "\t", "v": "\v", "\\": "\\"}
COPY_ESCAPE_RE = re.compile(r"\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|.)")


def _scan(line, state):
    """Advance the quote state over one line. state = [dollar_tag or None, in_single_quote]."""
    i = 0
    while i < len(line):
        tag, in_quote = state
        if tag:
            end = line.find(tag, i)
            if end < 0:
                return
            state[0], i = None, end + len(tag)
        elif in_quote:
            end = line.find("'", i)
            if end < 0:
                return
            if line.startswith("''", end):
                i = end + 2
            else:
                state[1], i = False, end + 1
        else:
            if line.startswith("--", i):
                return
            if line[i] == "'":
                state[1], i = True, i + 1
            elif line[i] == "$" and (m := DOLLAR_TAG_RE.match(line, i)):
                state[0], i = m.group(0), m.end()
            else:
                i += 1


def unescape_copy_value(value):
    """One COPY text-format field -> Python string, or None for \\N."""
    if value == r"\N":
        return None

    def repl(m):
        s = m.group(1)
        if s[0] == "x" and len(s) > 1:
            return chr(int(s[1:], 16))
        if s[0] in "01234567":
            return chr(int(s, 8))
        return COPY_ESCAPES.get(s, s)

    return COPY_ESCAPE_RE.sub(repl, value)


def _is_comment_only(sql):
    return all(not line.strip() or line.lstrip().startswith("--") for line in sql.splitlines())


def read(path):
    """Yield ("sql", statement) or ("copy", table, columns, rows) in file order."""
    with open(path, encoding="utf-8") as f:
        buf, state = [], [None, False]
        for line in f:
            line = line.rstrip("\n")
            buf.append(line)
            _scan(line, state)
            if state[0] or state[1] or not line.rstrip().endswith(";"):
                continue
            sql = "\n".join(buf).strip()
            buf = []
            body = "\n".join(l for l in sql.splitlines() if not l.lstrip().startswith("--")).strip()
            if _is_comment_only(sql):
                continue
            if m := COPY_RE.match(body):
                rows = []
                for data in f:
                    data = data.rstrip("\n")
                    if data == "\\.":
                        break
                    rows.append([unescape_copy_value(v) for v in data.split("\t")])
                yield "copy", m.group(1), [c.strip() for c in m.group(2).split(",")], rows
            else:
                yield "sql", body

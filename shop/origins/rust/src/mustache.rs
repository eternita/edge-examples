// Mustache, rendered the way the Node origin's `mustache` (mustache.js 4) renders it.
//
// SPEC §3 asks for "the library's default HTML escaping", and the stores have to agree byte for
// byte, so the escaping is mustache.js's: it escapes `/`, `=` and the backtick as well as the usual
// five (the login form's `return` value comes out as `&#x2F;account`). Neither Rust crate does that:
// `mustache` 0.9 escapes five characters and `ramhorns` 1.0 four, and neither lets you swap the
// escaper. So this is the part of mustache.js the templates use, about 150 lines: variables
// (escaped, and `{{{ }}}` / `{{& }}` raw), sections and inverted sections with JavaScript
// truthiness, lists, lookups up the context stack (`{{#combine}}` inside a list item reads the
// page's value), partials, comments, and mustache.js's rule for "standalone" tag lines. Views are
// `serde_json::Value`s, which is what a view is in JavaScript anyway.

use serde_json::Value;
use std::{collections::HashMap, fs, path::Path};

enum Node {
    Text(String),
    Var { name: String, escape: bool },
    Section { name: String, inverted: bool, body: Vec<Node> },
    Partial(String),
}

enum Tok {
    Text(String),
    Var { name: String, escape: bool },
    Open { name: String, inverted: bool },
    Close(String),
    Partial(String),
    Comment,
}

/// Every template under `templates/`, named by its path without `.mustache` (`pages/home`), and
/// the partials by their bare name, as `{{> name}}` reaches them.
pub struct Templates {
    named: HashMap<String, Vec<Node>>,
    partials: HashMap<String, Vec<Node>>,
}

impl Templates {
    pub fn load(root: &Path) -> Result<Templates, String> {
        let mut t = Templates { named: HashMap::new(), partials: HashMap::new() };
        for dir in ["pages", "fragments", "partials"] {
            let entries = fs::read_dir(root.join(dir)).map_err(|e| format!("{}: {e}", root.join(dir).display()))?;
            for entry in entries.flatten() {
                let path = entry.path();
                let Some(name) = path.file_name().and_then(|n| n.to_str()).and_then(|n| n.strip_suffix(".mustache")) else { continue };
                let src = fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))?;
                let nodes = parse(&src).map_err(|e| format!("{}: {e}", path.display()))?;
                if dir == "partials" { t.partials.insert(name.to_string(), nodes); } else { t.named.insert(format!("{dir}/{name}"), nodes); }
            }
        }
        Ok(t)
    }

    pub fn render(&self, name: &str, view: &Value) -> String {
        let mut out = String::new();
        if let Some(nodes) = self.named.get(name) { self.render_nodes(nodes, &mut vec![view], &mut out); }
        out
    }

    fn render_nodes<'v>(&self, nodes: &[Node], stack: &mut Vec<&'v Value>, out: &mut String) {
        for node in nodes {
            match node {
                Node::Text(t) => out.push_str(t),
                Node::Var { name, escape } => match lookup(stack, name) {
                    None | Some(Value::Null) => {}
                    Some(v) if *escape => out.push_str(&escape_html(&js_string(v))),
                    Some(v) => out.push_str(&js_string(v)),
                },
                Node::Section { name, inverted: false, body } => match lookup(stack, name) {
                    Some(v) if truthy(Some(v)) => match v {
                        Value::Array(items) => for item in items { self.render_pushed(body, stack, item, out) },
                        Value::Bool(true) => self.render_nodes(body, stack, out),
                        other => self.render_pushed(body, stack, other, out),
                    },
                    _ => {}
                },
                Node::Section { name, inverted: true, body } => {
                    let v = lookup(stack, name);
                    if !truthy(v) || matches!(v, Some(Value::Array(a)) if a.is_empty()) { self.render_nodes(body, stack, out) }
                }
                // A partial is rendered in the current context; one that does not exist renders nothing.
                Node::Partial(name) => if let Some(p) = self.partials.get(name) { self.render_nodes(p, stack, out) },
            }
        }
    }

    fn render_pushed<'v>(&self, body: &[Node], stack: &mut Vec<&'v Value>, ctx: &'v Value, out: &mut String) {
        stack.push(ctx);
        self.render_nodes(body, stack, out);
        stack.pop();
    }
}

/// mustache.js's lookup: the innermost context that has the name wins, even when its value is
/// null; `.` is the current context; `a.b` walks into the first context where `a` resolves.
fn lookup<'a>(stack: &[&'a Value], name: &str) -> Option<&'a Value> {
    if name == "." { return stack.last().copied(); }
    for ctx in stack.iter().rev() {
        let mut v = Some(*ctx);
        let mut hit = false;
        for part in name.split('.') {
            hit = matches!(v, Some(Value::Object(m)) if m.contains_key(part));
            v = v.and_then(|x| x.get(part));
        }
        if hit { return v; }
    }
    None
}

/// JavaScript truthiness, which is what decides a mustache.js section.
fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// JavaScript's `String(v)`.
fn js_string(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => match n.as_f64() {
            Some(f) if n.is_f64() && f.fract() == 0.0 && f.abs() < 1e21 => format!("{f:.0}"),
            _ => n.to_string(),
        },
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().map(|x| if x.is_null() { String::new() } else { js_string(x) }).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// mustache.js's `escapeHtml`, character for character.
fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            '/' => out.push_str("&#x2F;"),
            '`' => out.push_str("&#x60;"),
            '=' => out.push_str("&#x3D;"),
            c => out.push(c),
        }
    }
    out
}

fn parse(src: &str) -> Result<Vec<Node>, String> {
    // 1. Tokens, with text split after every newline so that each line can be looked at alone.
    let mut toks = Vec::new();
    let push_text = |toks: &mut Vec<Tok>, text: &str| {
        for line in text.split_inclusive('\n') { toks.push(Tok::Text(line.to_string())); }
    };
    let mut rest = src;
    while let Some(i) = rest.find("{{") {
        push_text(&mut toks, &rest[..i]);
        let after = &rest[i + 2..];
        let (tok, len) = if let Some(inner) = after.strip_prefix('{') {
            let end = inner.find("}}}").ok_or("unclosed {{{")?;
            (Tok::Var { name: inner[..end].trim().into(), escape: false }, end + 4)
        } else {
            let end = after.find("}}").ok_or("unclosed {{")?;
            let tag = &after[..end];
            let name = tag.get(1..).unwrap_or("").trim().to_string();
            let tok = match tag.chars().next() {
                Some('#') => Tok::Open { name, inverted: false },
                Some('^') => Tok::Open { name, inverted: true },
                Some('/') => Tok::Close(name),
                Some('>') => Tok::Partial(name),
                Some('&') => Tok::Var { name, escape: false },
                Some('!') => Tok::Comment,
                Some('=') => return Err("set-delimiter tags are not supported".into()),
                _ => Tok::Var { name: tag.trim().into(), escape: true },
            };
            (tok, end + 2)
        };
        toks.push(tok);
        rest = &after[len..];
    }
    push_text(&mut toks, rest);

    // 2. mustache.js's standalone rule: a line holding tags but no variable, and nothing else but
    //    whitespace, loses that whitespace and its newline. A last line without a newline keeps it.
    let mut kept = Vec::new();
    let mut line = Vec::new();
    for tok in toks {
        let ends_line = matches!(&tok, Tok::Text(t) if t.ends_with('\n'));
        line.push(tok);
        if ends_line { flush_line(&mut line, &mut kept, true); }
    }
    flush_line(&mut line, &mut kept, false);

    // 3. The tree.
    let mut stack: Vec<(Option<(String, bool)>, Vec<Node>)> = vec![(None, Vec::new())];
    for tok in kept {
        let node = match tok {
            Tok::Text(t) => Node::Text(t),
            Tok::Var { name, escape } => Node::Var { name, escape },
            Tok::Partial(name) => Node::Partial(name),
            Tok::Comment => continue,
            Tok::Open { name, inverted } => { stack.push((Some((name, inverted)), Vec::new())); continue; }
            Tok::Close(name) => {
                let (Some((open, inverted)), body) = stack.pop().ok_or("unbalanced")? else { return Err(format!("unopened section {name}")) };
                if open != name { return Err(format!("unclosed section {open}")); }
                Node::Section { name, inverted, body }
            }
        };
        stack.last_mut().ok_or("unbalanced")?.1.push(node);
    }
    match stack.pop() {
        Some((None, nodes)) if stack.is_empty() => Ok(merge_text(nodes)),
        _ => Err("unclosed section".into()),
    }
}

fn flush_line(line: &mut Vec<Tok>, kept: &mut Vec<Tok>, complete: bool) {
    let has_tag = line.iter().any(|t| !matches!(t, Tok::Text(_)));
    let standalone = complete && has_tag
        && line.iter().all(|t| match t { Tok::Text(s) => s.chars().all(char::is_whitespace), Tok::Var { .. } => false, _ => true });
    for tok in line.drain(..) {
        if !(standalone && matches!(tok, Tok::Text(_))) { kept.push(tok); }
    }
}

fn merge_text(nodes: Vec<Node>) -> Vec<Node> {
    let mut out: Vec<Node> = Vec::new();
    for node in nodes {
        match (out.last_mut(), node) {
            (Some(Node::Text(prev)), Node::Text(t)) => prev.push_str(&t),
            (_, Node::Section { name, inverted, body }) => out.push(Node::Section { name, inverted, body: merge_text(body) }),
            (_, n) => out.push(n),
        }
    }
    out
}

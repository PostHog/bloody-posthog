# Writes every ```blood block of the given Markdown files to OUT as a Blood file of its own, so
# that `blood check` can compile the documentation. Usage:
#   awk -v out=DIR -f scripts/doc-snippets.awk README.md posthog/skill/SKILL.md ...
#
# A block of whole definitions is written as it is. A block of statements is put inside a function
# that has a `client`, a `token`, `flags`, a `cart` and an error `e`, unless the block makes its
# own. What a block calls and does not define, such as `pay` or `run_app`, gets an empty
# definition. Manifests are left out: scripts/test-package.sh installs with them.

function uses(text, name) { return text ~ ("(^|[^A-Za-z_.])" name "\\(") }
function defines(text, name) { return text ~ ("(^|\n)(pub )?fn " name "\\(") }
function stub(text, name, code) { if (uses(text, name) && !defines(text, name)) printf "%s\n", code > file }

function emit(text, where,    first, whole, lines, n, i, body) {
  first = text
  sub(/^[ \n]*/, "", first)
  if (first ~ /^(Package|Dep|deps:)/ || text ~ /@export/) return
  count++
  file = sprintf("%s/s%02d.blood", out, count)
  printf "// %s\nnamespace docs.s%02d\n\n", where, count > file
  # With the documentation of the file, which would be attached to nothing.
  gsub(/(^|\n)(\/\/\/[^\n]*\n)*namespace [a-z_.]+\n/, "\n", text)
  whole = text ~ /(^|\n)(pub fn|fn|layer|test|enum|struct|@derive)/

  if (text ~ /(^|[^A-Za-z_])Cart([^A-Za-z_]|$)/ || uses(text, "pay") || (!whole && text ~ /(^|[^A-Za-z_.])cart([^A-Za-z_]|$)/)) print "struct Cart {}" > file
  if (text !~ /enum PayError/ && (uses(text, "pay") || (!whole && text ~ /(^|[^A-Za-z_.$])e([^A-Za-z_]|$)/))) print "@derive(Copy, Show)\nenum PayError { Declined { code: u32 } }" > file
  stub(text, "pay", "fn pay(_cart: Cart) fails { PayError } { fail .Declined { code: 51 } }")
  stub(text, "checkout", "fn checkout(client: posthog.Client, user_id: str, amount: u64) -> bool needs { posthog.Services } {\n    client.capture(posthog.Event.new(user_id, \"Checked Out\").with(\"amount\", amount)).is_queued()\n}")
  stub(text, "handle_request", "fn handle_request(client: posthog.Client, user_id: str, _tracing: posthog.TracingContext) -> bool needs { posthog.Services } {\n    client.capture(posthog.Event.new(user_id, \"Checked Out\")).is_queued()\n}")
  stub(text, "use_color", "fn use_color(_color: str) {}")
  stub(text, "new_checkout", "fn new_checkout() {}")
  stub(text, "old_checkout", "fn old_checkout() {}")
  stub(text, "page", "fn page(_message: str) {}")
  stub(text, "run_server", "fn run_server(client: posthog.Client) needs { posthog.Services } { let _ = client.pending() }")
  stub(text, "run_app", "fn run_app(client: posthog.Client) needs { posthog.Services } { let _ = client.pending() }")
  stub(text, "serve", "fn serve(client: posthog.Client) needs { posthog.Services } { let _ = client.pending() }")
  print "" > file

  if (whole) { printf "%s", text > file; close(file); return }

  own = text ~ /let client =/
  printf "fn snippet(%s) needs { posthog.Services, std.sys.Env, std.tasks.Tasks } {\n", (own ? "" : "client: posthog.Client") > file
  if (text ~ /(^|[^A-Za-z_.])token([^A-Za-z_]|$)/) print "    let token = \"phc_test\"" > file
  body = ""
  n = split(text, lines, "\n")
  for (i = 1; i <= n; i++) if (lines[i] != "") body = body "    " lines[i] "\n"
  if (!own && text !~ /let flags =/ && text ~ /(^|[^A-Za-z_.])flags\./) print "    let flags = client.evaluate_flags(posthog.FlagContext.new(\"user-1\"))" > file
  if (text ~ /(^|[^A-Za-z_.])cart([^A-Za-z_]|$)/) print "    let cart = Cart {}" > file
  if (text !~ /e =>/ && text ~ /(^|[^A-Za-z_.$])e([^A-Za-z_]|$)/) print "    let e = PayError.Declined { code: 51 }" > file
  printf "%s", body > file
  if (own && text !~ /shutdown|move client/) print "    let _ = client.shutdown()" > file
  # A block may end in a value, which a function without a result cannot.
  print "    let _ = 0u8\n}" > file
  close(file)
}

/^ *```blood$/ { inside = 1; text = ""; where = FILENAME ":" FNR; next }
/^ *```$/ { if (inside) emit(text, where); inside = 0; next }
inside { text = text $0 "\n" }

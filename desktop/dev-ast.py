import ast, json, sys
try:
    tree = ast.parse(sys.stdin.read())
    rows = []
    def visit(n, owner="module"):
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            rows.append(dict(line=n.lineno, kind="definition", name=n.name))
            owner = n.name
        elif isinstance(n, (ast.Import, ast.ImportFrom)):
            rows.append(dict(line=n.lineno, kind="import", name=("." * getattr(n, "level", 0)) + (getattr(n, "module", None) or ",".join(a.name for a in n.names))))
        elif isinstance(n, ast.Call):
            name = ast.unparse(n.func)[:100]
            rows.append(dict(line=n.lineno, kind="call", name=name, owner=owner))
        elif isinstance(n, ast.Assign) and isinstance(n.value, ast.Name):
            for target in n.targets:
                if isinstance(target, ast.Name):
                    rows.append(dict(line=n.lineno, kind="flow", name=n.value.id, target=target.id, owner=owner))
        elif isinstance(n, ast.Return) and isinstance(n.value, ast.Name):
            rows.append(dict(line=n.lineno, kind="flow", name=n.value.id, target="return " + owner, owner=owner))
        for child in ast.iter_child_nodes(n):
            visit(child, owner)
    visit(tree)
    print(json.dumps(rows[:300]))
except (SyntaxError, ValueError, RecursionError):
    print("[]")

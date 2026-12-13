import operator
from collections import defaultdict, deque

OPS = {
    "==": operator.eq,
    "!=": operator.ne,
    ">": operator.gt,
    ">=": operator.ge,
    "<": operator.lt,
    "<=": operator.le,
    "in": lambda a, b: a in b,
    "not_in": lambda a, b: a not in b,
}

VALID_NODE_TYPES = {"START", "OFFICE", "STUDENT_DEPARTMENT", "END"}


def validate_workflow_dag(nodes: list[dict], edges: list[dict]) -> None:
    for node in nodes:
        if node.get("node_type") not in VALID_NODE_TYPES:
            raise ValueError(f"Unsupported workflow node_type: {node.get('node_type')}")

    start_nodes = [n["id"] for n in nodes if n["node_type"] == "START"]
    end_nodes = [n["id"] for n in nodes if n["node_type"] == "END"]
    if len(start_nodes) != 1 or len(end_nodes) != 1:
        raise ValueError("Workflow must contain exactly one START node and one END node")

    for node in nodes:
        if node["node_type"] == "OFFICE" and node.get("office_id") is None:
            raise ValueError(f"OFFICE node {node['id']} must be assigned to an office")
        if node["node_type"] != "OFFICE" and node.get("office_id") is not None:
            raise ValueError(f"{node['node_type']} node {node['id']} cannot specify an office_id")

    start_id, end_id = start_nodes[0], end_nodes[0]
    node_ids = {n["id"] for n in nodes}
    adj: dict[int, list[dict]] = defaultdict(list)
    rev_adj: dict[int, list[int]] = defaultdict(list)
    in_degree: dict[int, int] = {nid: 0 for nid in node_ids}

    for edge in edges:
        src, dst = edge["source_node_id"], edge["target_node_id"]
        if src not in node_ids or dst not in node_ids:
            raise ValueError("Edge references a node outside this workflow")
        if src == end_id or dst == start_id:
            raise ValueError("START cannot have incoming edges and END cannot have outgoing edges")
        adj[src].append(edge)
        rev_adj[dst].append(src)
        in_degree[dst] += 1

    queue = deque([nid for nid, deg in in_degree.items() if deg == 0])
    visited = 0
    while queue:
        curr = queue.popleft()
        visited += 1
        for edge in adj[curr]:
            nxt = edge["target_node_id"]
            in_degree[nxt] -= 1
            if in_degree[nxt] == 0:
                queue.append(nxt)

    if visited != len(node_ids):
        raise ValueError("Invalid workflow: cycle detected in approval graph")

    reachable_from_start = {start_id}
    bfs = deque([start_id])
    while bfs:
        curr = bfs.popleft()
        for edge in adj[curr]:
            nxt = edge["target_node_id"]
            if nxt not in reachable_from_start:
                reachable_from_start.add(nxt)
                bfs.append(nxt)
    if reachable_from_start != node_ids:
        raise ValueError("Invalid workflow: contains unreachable nodes")

    can_reach_end = {end_id}
    rev_bfs = deque([end_id])
    while rev_bfs:
        curr = rev_bfs.popleft()
        for prev in rev_adj[curr]:
            if prev not in can_reach_end:
                can_reach_end.add(prev)
                rev_bfs.append(prev)
    if can_reach_end != node_ids:
        raise ValueError("Invalid workflow: every stage must have a valid path to END")

    for nid in node_ids:
        if nid == end_id:
            continue
        outgoing = adj[nid]
        unconditional_count = sum(1 for e in outgoing if e.get("condition") is None)
        if unconditional_count != 1:
            raise ValueError(
                f"Node {nid} must define exactly one unconditional fallback edge (found {unconditional_count})"
            )


def _evaluate_leaf_condition(rule: dict, context: dict) -> bool:
    if not isinstance(rule, dict):
        return False
    field = rule.get("field")
    op_name = rule.get("op")
    expected = rule.get("value")
    if field not in context or op_name not in OPS:
        return False
    try:
        return bool(OPS[op_name](context[field], expected))
    except TypeError:
        return False


def evaluate_condition(condition: dict | None, context: dict) -> bool:
    if condition is None:
        return True
    if not isinstance(condition, dict):
        return False
    if "rules" in condition:
        logic = condition.get("logic")
        rules = condition.get("rules")
        if not isinstance(rules, list) or not rules:
            return False
        if logic == "AND":
            return all(_evaluate_leaf_condition(rule, context) for rule in rules)
        if logic == "OR":
            return any(_evaluate_leaf_condition(rule, context) for rule in rules)
        return False
    return _evaluate_leaf_condition(condition, context)


def resolve_next_node_id(current_node_id: int, edges: list[dict], context: dict) -> int:
    outgoing = [e for e in edges if e["source_node_id"] == current_node_id]
    outgoing.sort(key=lambda e: (e.get("condition") is None, e.get("priority", 0)))

    for edge in outgoing:
        if evaluate_condition(edge.get("condition"), context):
            return edge["target_node_id"]

    raise ValueError(f"No matching workflow transition found from node {current_node_id}")

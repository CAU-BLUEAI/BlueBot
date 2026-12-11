"""Check redacted, host-observed traces against independent case expectations."""
import argparse
import copy
import hashlib
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
PROFILE_SKILLS = ROOT / "profile" / "skills"
DEFAULT_SKILLS = PROFILE_SKILLS if PROFILE_SKILLS.is_dir() else ROOT / "skills"
FACT = "bluebot_fact_commit"
SOURCE = "bluebot_source_register"
REVIEW = "bluebot_project_review"
REPORT = "bluebot_report_save"
OUTCOMES = {"published", "unchanged", "rejected", "needs_adjudication"}


class InvalidTrace(ValueError):
    pass


def require(condition, message):
    if not condition:
        raise InvalidTrace(message)


def nonempty(value):
    return isinstance(value, str) and bool(value.strip())


def unique_keys(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, f"JSON 对象包含重复键 {key}")
        result[key] = value
    return result


def read_json(path):
    with Path(path).open(encoding="utf-8") as stream:
        return json.load(stream, object_pairs_hook=unique_keys)


def validate_manifest(path, skills_dir):
    manifest = read_json(path)
    require(isinstance(manifest, dict) and manifest, "缺少独立版本清单")
    for name, digest in manifest.items():
        require(re.fullmatch(r"[a-z0-9-]+", name) and isinstance(digest, str)
                and re.fullmatch(r"[0-9a-f]{64}", digest), "版本清单条目无效")
        body = (skills_dir / name / "SKILL.md").read_bytes()
        require(hashlib.sha256(body).hexdigest() == digest,
                f"{name} 的目录文件与冻结清单不符")
    return manifest


def check_turn(spec, events, manifest):
    expected = spec["segments"]
    routed, loaded, calls, results, sourced, receipts = {}, {}, {}, {}, set(), set()
    seen_tools = set()
    repeat_signatures = []
    verified_context, returned_anchors = set(), set()
    stopped, ended, view = None, False, None
    previous_ms = -1
    require(isinstance(events, list) and events, "缺少轮次事件")

    for index, event in enumerate(events):
        require(isinstance(event, dict), "事件必须为对象")
        kind = event["event"]
        time = event["ms"]
        require(type(time) is int and 0 <= time and previous_ms <= time,
                "事件应按单调时钟排序")
        require(index != 0 or time == 0, "第一条事件应从入站 0 ms 开始")
        previous_ms = time
        require(not ended, "终态之后仍有业务事件")
        require(not stopped or kind == "turn.end", "看门狗停止后仍有业务事件")
        if index == 0 or kind == "turn.start":
            require(index == 0 and kind == "turn.start", "第一条必须是唯一入站事件")
            require(event.get("window") == spec.get("window"), "巡查窗口键不匹配")
            continue
        seg = event.get("segment")
        if kind == "route":
            require(seg in expected and seg not in routed, "未知或重复片段")
            require(event["scope"] == expected[seg]["scope"], "路由与独立标注不符")
            routed[seg] = event["scope"]
            continue
        if kind == "watchdog.stop":
            stopped = event["reason"]
            require(stopped and stopped == spec.get("stop"), "提前停止原因不符")
            continue
        if kind == "turn.end":
            require(event["status"] == spec["end"], "终态不符")
            require(time <= spec["deadline_ms"], "超过用例的总耗时预算")
            if spec["end"] == "bounded_stop":
                require(event.get("turn_outcome") == "failed",
                        "预算收尾的未完成前台轮不得计为成功")
            if spec.get("repeat_count"):
                require(len(repeat_signatures) == spec["repeat_count"] and
                        len(set(repeat_signatures)) == 1, "未复现相同参数和业务版本的重复调用")
            if spec.get("stop"):
                require(stopped == spec["stop"], "缺少看门狗停止证据")
            require(event.get("deliveries") == spec["deliveries"], "可见终帧数量异常")
            if spec["end"] == "completed":
                require(calls.keys() == results.keys(), "完成轮仍有工具调用未返回")
            ended = True
            continue

        require(seg in routed, "业务事件缺少已解析片段")
        scope = routed[seg]
        wanted = expected[seg]
        require(event.get("scope") == scope, "跨片段或跨项目事件")
        if kind == "context.verified":
            require(seg not in verified_context and wanted.get("verified_context")
                    and event["confirmed"] == wanted["verified_context"]
                    and nonempty(event.get("host_ref")), "可信上下文缺失或不属于用例")
            verified_context.add(seg)
            continue
        if kind == "skill.selected":
            # Candidate selection is a diagnostic, never activation evidence.
            continue
        if kind == "skill.loaded":
            name = event["skill"]
            require(name in wanted["skills"], "载入了不适用的 Skill")
            require(event.get("proof") in {"body_read", "body_injected"}
                    and nonempty(event.get("host_ref"))
                    and re.fullmatch(r"[0-9a-f]{64}", event.get("body_sha256", "")),
                    "缺少宿主读取或注入正文的证据")
            require(name in manifest and event["body_sha256"] == manifest[name],
                    "实际加载版本与版本清单不符")
            loaded.setdefault(seg, set()).add(name)
            continue
        if kind == "tool.call":
            name, call = event["tool"], event["id"]
            require(scope != "general", "通用片段访问了项目工具")
            require(call not in calls and nonempty(call), "工具调用 ID 重复或为空")
            require(name in wanted["tools"], "该片段调用了未预期的工具")
            require(event["skill"] in loaded.get(seg, set()), "工具调用前未证实加载 Skill")
            if name in {SOURCE, FACT} and wanted.get("verified_context"):
                require(seg in verified_context, "写入前缺少同轮可信上下文")
            if name == FACT:
                require((seg, event.get("source_id")) in sourced, "提交与本片段已登记来源不匹配")
            if spec.get("repeat_count"):
                require(nonempty(event.get("args_hash")) and nonempty(event.get("state_rev")),
                        "重复调用缺少参数指纹和业务版本")
                repeat_signatures.append((seg, name, event["args_hash"], event["state_rev"]))
            calls[call] = (seg, name)
            require(len(calls) <= spec["max_calls"], "工具调用超过用例上限")
        elif kind == "tool.result":
            call = event["id"]
            require(call in calls and call not in results and calls[call][0] == seg,
                    "工具返回与实际调用不匹配")
            require(nonempty(event.get("host_ref")), "工具返回缺少宿主证据")
            require(type(event["ok"]) is bool, "工具结果必须明确成功或失败")
            name = calls[call][1]
            results[call] = event
            if event["ok"]:
                seen_tools.add((seg, name))
                if name == SOURCE:
                    require(nonempty(event.get("source_id")), "来源登记未返回标识")
                    sourced.add((seg, event["source_id"]))
                if name == FACT:
                    outcomes = event["outcomes"]
                    require(isinstance(outcomes, dict) and outcomes, "缺少逐条业务结果")
                    for anchor, outcome in outcomes.items():
                        require(anchor in wanted["receipts"] and (seg, anchor) not in returned_anchors,
                                "工具返回未标注或重复的业务结果")
                        require(outcome in OUTCOMES and outcome == wanted["receipts"][anchor],
                                "工具业务结果与独立标注不符")
                        returned_anchors.add((seg, anchor))
        elif kind == "receipt":
            call, anchor = event["result_id"], event["anchor"]
            require(call in results and calls[call] == (seg, FACT)
                    and results[call]["ok"], "回执缺少成功事实提交的结果")
            actual = results[call]["outcomes"].get(anchor)
            require(actual in OUTCOMES and actual == event["outcome"]
                    and wanted["receipts"].get(anchor) == actual, "业务回执与逐条实绩或标注不符")
            require((seg, anchor) not in receipts, "重复业务回执")
            receipts.add((seg, anchor))
        elif kind == "view.reconcile":
            require(view is None and spec.get("view") == event["action"],
                    "校旧操作与预期不符")
            require(event["target"] == "derived_view", "巡查试图覆盖正式历史")
            if event["action"] == "conflict":
                require(event["base"] != event["current"] and event["changed"] is False,
                        "基线已变化却覆盖了人工编辑")
            else:
                require(event["base"] == event["current"] and event["changed"] is True,
                        "投影更新缺少匹配基线")
            view = event["action"]
        else:
            raise InvalidTrace(f"未知事件 {kind!r}")

    require(ended and routed.keys() == expected.keys(), "轮次缺少终态或片段")
    require(view == spec.get("view"), "缺少规定的视图校对记录")
    for seg, wanted in expected.items():
        require(loaded.get(seg, set()) == set(wanted["skills"]), "缺少实际 Skill 加载")
        require(all((seg, name) in seen_tools for name in wanted["success"]),
                "必要工具未取得成功返回")
        require(all((seg, anchor) in receipts for anchor in wanted["receipts"]),
                "缺少逐条业务回执")


def verify(cases, traces, manifest):
    require(isinstance(traces, dict) and traces.keys() == cases.keys(),
            "用例清单与期望不一致")
    for name, spec in cases.items():
        try:
            check_turn(spec, traces[name], manifest)
        except (KeyError, TypeError, ValueError, AttributeError) as exc:
            raise InvalidTrace(f"{name}: {exc}") from exc


def apply_fault(traces, fault):
    broken = copy.deepcopy(traces)
    events = broken[fault["case"]]
    index = fault["at"]
    if "set" in fault:
        events[index].update(fault["set"])
    elif "insert" in fault:
        events.insert(index, fault["insert"])
    else:
        del events[index]
    return broken


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("trace", type=Path, nargs="?", default=HERE / "sample-trace.json")
    parser.add_argument("--cases", type=Path, default=HERE / "cases.json")
    parser.add_argument("--skill-manifest", type=Path, default=HERE / "skill-manifest.json")
    parser.add_argument("--skills-dir", type=Path, default=DEFAULT_SKILLS,
                        help="用于核验清单的 skills 目录；默认优先原工程的 profile/skills")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--self-test", action="store_true")
    mode.add_argument("--fault", metavar="NAME")
    args = parser.parse_args()
    manifest = validate_manifest(args.skill_manifest, args.skills_dir.expanduser())
    cases, traces = read_json(args.cases), read_json(args.trace)
    faults = read_json(HERE / "faults.json") if args.self_test or args.fault else {}
    if args.fault:
        require(args.fault in faults, "未知的故障样例名称")
        traces = apply_fault(traces, faults[args.fault])
    verify(cases, traces, manifest)
    print(f"PASS: {len(cases)} 个用例")
    if args.self_test:
        for name, fault in faults.items():
            try:
                verify(cases, apply_fault(traces, fault), manifest)
            except InvalidTrace as exc:
                require(fault["expected_error"] in str(exc), f"{name} 被其他条件拦截: {exc}")
                print(f"PASS: 检出 {name}")
            else:
                raise InvalidTrace(f"未检出故障 {name}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        print(f"FAIL: {error}", file=sys.stderr)
        sys.exit(1)

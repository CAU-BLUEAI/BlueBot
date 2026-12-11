"""Check the seven release Skill files against a specified BlueBot DSH_HOME."""
import argparse
import hashlib
import sys
from pathlib import Path

SKILLS = (
    "project-context-align", "project-record", "feedback-summary", "todo-tracker",
    "project-notify", "schedule-checkin", "office-doc-extract",
)
ROOT = Path(__file__).resolve().parents[2]
PROFILE_SKILLS = ROOT / "profile" / "skills"
DEFAULT_SKILLS = PROFILE_SKILLS if PROFILE_SKILLS.is_dir() else ROOT / "skills"


def file_digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def check_install(home, skills_dir):
    installed = home / "skills"
    if not installed.is_dir():
        print(f"缺少独立实例的 skills 目录：{installed}", file=sys.stderr)
        return 2

    print(f"源目录 {skills_dir}；安装目录 {installed}")
    differences = 0
    for name in SKILLS:
        source = skills_dir / name / "SKILL.md"
        target = installed / name / "SKILL.md"
        expected = file_digest(source)
        if not target.is_file():
            print(f"缺少   {name}")
            differences += 1
            continue
        actual = file_digest(target)
        if actual != expected:
            print(f"不一致 {name}  交付 {expected[:12]}  现场 {actual[:12]}")
            differences += 1
        else:
            print(f"一致   {name}  {actual[:12]}")

    print(f"7 份文件中 {7 - differences} 份与交付版本字节一致。")
    print("此检查只核对部署文件；每轮是否加载与实际执行需要运行轨迹。")
    return int(differences > 0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", type=Path, required=True,
                        help="BlueBot 实例的独立 DSH_HOME，例如 E:/BlueBot/runtime/dsh-home")
    parser.add_argument("--skills-dir", type=Path, default=DEFAULT_SKILLS,
                        help="用于比对的源 skills 目录；默认优先原工程的 profile/skills")
    args = parser.parse_args()
    return check_install(args.home.expanduser(), args.skills_dir.expanduser())


if __name__ == "__main__":
    try:
        sys.exit(main())
    except OSError as error:
        print(f"无法读取检查文件：{error}", file=sys.stderr)
        sys.exit(2)

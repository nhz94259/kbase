"""Initialize the first account from the server operator's terminal."""

import argparse
import getpass
import os

from pydantic import ValidationError

from .access.accounts import initialize_admin
from .access.schemas import AccountDetails
from .core.common import APIError
from .core.config import DEFAULT_DATA_DIR
from .core.database import open_database


def main() -> None:
    default_data = DEFAULT_DATA_DIR
    parser = argparse.ArgumentParser(description="初始化知识召回工作台的第一个账号")
    parser.add_argument("--account", required=True, help="管理员登录账号")
    parser.add_argument("--name", required=True, help="管理员姓名")
    parser.add_argument("--data-dir", default=os.environ.get("WORKSPACE_DATA_DIR", default_data))
    args = parser.parse_args()
    password = getpass.getpass("初始密码（至少 8 个字符）：")
    confirmation = getpass.getpass("再次输入密码：")
    if password != confirmation:
        parser.error("两次密码输入不一致")
    try:
        account = AccountDetails(account=args.account, nickname=args.name, password=password)
        user = initialize_admin(open_database(args.data_dir, os.getenv("WORKSPACE_DATABASE_URL")), account)
    except ValidationError:
        parser.error("请检查账号、姓名和初始密码的格式")
    except APIError as exc:
        parser.error(exc.message)
    print(f"初始账号已创建：{user.account}。登录后可创建团队并添加成员。")


if __name__ == "__main__":
    main()

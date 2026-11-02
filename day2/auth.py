"""Compatibility helpers for the original command-line player.

Web registration remains the single registration path so verification and
password policy cannot drift. The CLI can safely authenticate existing users
without storing or echoing plaintext passwords.
"""

from getpass import getpass

from auth_routes import verify_password
from auth_store import get_password_hash

green = "\033[1;4;32m"
red = "\033[1;4;31m"
yellow = "\033[1;4;33m"
reset = "\033[0m"


def user_details() -> bool:
    print(
        f"{yellow}Command-line registration has been retired. "
        f"Create your account through the Finix web app.{reset}"
    )
    return False


def login() -> bool:
    email = input(f"{green}Email:{reset}  ").strip().lower()
    password = getpass(f"{yellow}Password:{reset}  ")
    stored = get_password_hash(email)
    if stored and verify_password(password, stored):
        print(f"{green}Login successful ✅{reset}\n")
        return True
    print(f"{red}Invalid credentials ❌{reset}")
    return False


import os
import secrets
import smtplib
from email.message import EmailMessage
from pathlib import Path


def _mail_settings():
    """Read mail settings from the process environment or this project's .env."""
    env_values = {}
    env_file = Path(__file__).resolve().parent / ".env"
    if env_file.exists():
        for line in env_file.read_text().splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            env_values[key.strip()] = value.strip().strip("\"'")

    sender = (
        os.environ.get("GMAIL_SENDER")
        or os.environ.get("SENDER_EMAIL")
        or env_values.get("GMAIL_SENDER")
        or env_values.get("SENDER_EMAIL")
    )
    app_password = (
        os.environ.get("GMAIL_APP_PASSWORD")
        or os.environ.get("SENDER_APP_PASSWORD")
        or env_values.get("GMAIL_APP_PASSWORD")
        or env_values.get("SENDER_APP_PASSWORD")
    )
    return sender, app_password

def generate_verification_code() -> str:
    return f"{secrets.randbelow(900000) + 100000}"


def send_verification(email, code: str | None = None):
    sender, app_password = _mail_settings()
    if not sender or not app_password:
        raise RuntimeError("GMAIL_SENDER / GMAIL_APP_PASSWORD not set")

    code = code or generate_verification_code()
    message = EmailMessage()
    message["From"] = sender
    message["To"] = email
    message["Subject"] = "Your Finix verification code"
    message.set_content(
        f"Your Finix verification code is: {code}\n\n"
        "If you did not create a Finix account, you can ignore this email."
    )

    with smtplib.SMTP("smtp.gmail.com", 587, timeout=10) as server:
        server.starttls()
        server.login(sender, app_password)
        server.send_message(message)
    return str(code)

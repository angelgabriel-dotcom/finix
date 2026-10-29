import os
import random
import smtplib

def send_verification(email):
    sender = os.environ.get("GMAIL_SENDER")
    app_password = os.environ.get("GMAIL_APP_PASSWORD")
    if not sender or not app_password:
        raise RuntimeError("GMAIL_SENDER / GMAIL_APP_PASSWORD not set")

    code = random.randint(100000, 999999)
    message = f"Subject: Your verification code\n\nYour code is: {code}"

    with smtplib.SMTP_SSL("smtp.gmail.com", 465, timeout=10) as server:
        server.login(sender, app_password)
        server.sendmail(sender, email, message)
    return str(code)
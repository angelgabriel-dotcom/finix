from auth import user_details
from auth import login
from pathlib import Path
from tempfile import TemporaryDirectory

import yt_dlp
from playsound import playsound

green  = "\033[1;4;32m"
yellow = "\033[1;4;33m"
reset  = "\033[0m"

def music_player():
   print(f"{green}you have so many options of songs here search for the song you want and it will be played for you{reset}")
   ask = input(f"{green} Here is your search bar: ").strip()
   if not ask:
      print(f"{yellow}Enter a song or artist to search for.{reset}")
      return
   print(f"{yellow}searching for {ask}{reset}")

   with TemporaryDirectory(prefix="finix-cli-") as download_dir:
      ydl_opts = {
         'format': 'bestaudio/best',
         'outtmpl': str(Path(download_dir) / 'track.%(ext)s'),
         'quiet': True,
      }

      with yt_dlp.YoutubeDL(ydl_opts) as ydl:
         info = ydl.extract_info(f"ytsearch1:{ask}", download=True)
         entries = info.get('entries') or []
         if not entries:
            print(f"{yellow}No matching track was found.{reset}")
            return
         filename = ydl.prepare_filename(entries[0])

      print(f"{green}Download Complete! Now Playing {ask}...{reset}")
      playsound(filename)
   print(f"{green}Done Playing: {ask} I Hope You Enjoyed The 🎵{reset}")

def music_menu():
   print(f"""{green}1, register
2, login{reset}\n""")
   choice = input(f"{green}pick an option:{reset}  ")
   if choice == "1":
      user_details()
   elif choice == "2":
      if login():
         music_player()


if __name__ == "__main__":
   music_menu()

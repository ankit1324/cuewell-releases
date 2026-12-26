/* Built by scripts/docs/build.js. */
window.CUEWELL_DOCS = [
 {
  "title": "Install Cuewell",
  "url": "install/",
  "group": "Start here",
  "sections": [
   {
    "id": "what-you-need",
    "title": "What you need",
    "text": "macOS 13 (Ventura) or later, Apple silicon or Intel. Hearing the interviewer through the computer's audio needs macOS 14.2 or later. Windows Windows 10 or 11, 64-bit Linux 64-bit (x64), with X11 or XWayland Get the file from Download ."
   },
   {
    "id": "macos",
    "title": "macOS",
    "text": "Download the .dmg for your Mac. Apple silicon is for M1 and later. Apple menu > About This Mac shows your chip. Open it and drag Cuewell to Applications. Open Cuewell. If macOS says it was not opened, choose Done ( Cancel on macOS 13 and 14), not Move to Trash . Go to System Settings > Privacy & Security , scroll down to Security , and choose Open Anyway . Choose Open Anyway again ( Open on macOS 13 and 14), then confirm with Touch ID or your Mac password. You do this once per download. Why the warning? Cuewell is signed with its own certificate and is not notarized by Apple."
   },
   {
    "id": "windows",
    "title": "Windows",
    "text": "Download the Installer . It needs no admin rights. The Portable file runs without installing. If the browser holds the file back, open its list of downloads and choose Keep . Open the file. If you see \"Windows protected your PC\", choose More info , then Run anyway . No \"Run anyway\"? Smart App Control on Windows 11 can block unsigned apps such as Cuewell, and it has no way to allow just one."
   },
   {
    "id": "linux",
    "title": "Linux",
    "text": "Download the AppImage , or the .deb on Ubuntu and Debian. For the AppImage, make it executable first: chmod +x Cuewell-*.AppImage Voice needs alsa-utils . The .deb installs it for you. On Linux, screen shares show the Cuewell windows. Hiding them works on macOS and Windows only."
   },
   {
    "id": "where-is-it",
    "title": "Where is it?",
    "text": "Cuewell has no Dock icon or taskbar button. Look for its toolbar at the top right of your screen, and its icon in the menu bar (macOS) or tray (Windows and Linux). Its icon and process use the name Terminal until you choose another one. Change it in Settings > Privacy & appearance > App icon ."
   },
   {
    "id": "update",
    "title": "Update",
    "text": "Cuewell does not update itself. Choose Check for Updates… in the menu of its menu bar or tray icon. If there is a new version, get the file from Download . Quit Cuewell from the same menu. Install the new file over the old one. On a Mac, drag it to Applications and choose Replace . Your settings and sign-in stay. The first-launch warning can come back, because it is a new download."
   },
   {
    "id": "remove",
    "title": "Remove",
    "text": "Quit Cuewell from its menu bar or tray icon. On a Mac, move Cuewell from Applications to the Trash. On Windows, uninstall it under Settings > Apps , or delete the portable file. On Linux, delete the AppImage or remove the cuewell package. To remove your resume, settings, sign-in, voice model and logs too, delete both folders: macOS: ~/Library/Application Support/cuewell and ~/.Cuewell Windows: %APPDATA%\\cuewell and %USERPROFILE%\\.Cuewell Linux: ~/.config/cuewell and ~/.Cuewell On a Mac, choose Go > Go to Folder in Finder and paste the path. On Windows, paste it in the File Explorer address bar. Your account stays. To delete it and its credits, write to us ."
   }
  ]
 },
 {
  "title": "Set up Cuewell",
  "url": "setup/",
  "group": "Start here",
  "sections": [
   {
    "id": "sign-in",
    "title": "Sign in",
    "text": "Open Cuewell and choose Get started . Type your email and choose Send code . Enter the 6-digit code from your inbox. There is no password. Your first 10 credits are free, once per person and computer."
   },
   {
    "id": "turn-on-voice",
    "title": "Turn on voice",
    "text": "On the Voice step, choose Continue . Voice downloads by itself (190 MB). You can finish setup while it runs. It downloads once. Your voice is then turned into text on your own computer."
   },
   {
    "id": "check-before-the-interview",
    "title": "Check before the interview",
    "text": "On the last step, choose Run the check . It uses no credits, and it tests: your microphone voice, by starting it screenshots computer audio, which is how Cuewell hears the interviewer (on a Mac, this needs macOS 14.2 or later) your sign-in, credits and shortcuts Run it again any time from the ⋯ menu on the toolbar."
   },
   {
    "id": "allow-permissions-on-macos",
    "title": "Allow permissions on macOS",
    "text": "macOS asks for these. They are all under System Settings > Privacy & Security . Permission What it is for Microphone Hearing you Screen Recording Taking screenshots System Audio Recording Hearing the interviewer, on macOS 14.2 or later Restart Cuewell after you change one."
   }
  ]
 },
 {
  "title": "Add your role and resume",
  "url": "interview-context/",
  "group": "Start here",
  "sections": [
   {
    "id": "add-your-interview",
    "title": "Add your interview",
    "text": "Open Settings with ⌘ , Command Comma and choose Interview context . Fill in the target role and the company. Paste the job description. Choose Upload resume… , then Choose file , and pick a PDF, Word, .txt or .md file. Others can see the file window if you're sharing your screen, so you can also paste the text. Add notes, such as topics you want to bring up. Everything saves by itself."
   },
   {
    "id": "add-facts-about-you",
    "title": "Add facts about you",
    "text": "Settings > About you holds your name, experience, skills, projects, notice period and expected salary. Fill in only what you want. It helps most with HR and behavioral questions. Before each interview , change the role, company and job description. Your resume can stay."
   },
   {
    "id": "where-it-is-kept",
    "title": "Where it is kept",
    "text": "It is stored on your computer and sent with each question. The resume file itself is not kept or sent, only its text. Clear all under About you removes those details. Keys are shown for macOS. On Windows and Linux, ⌃ and ⌘ are Ctrl, ⌥ is Alt, and ⌫ is Backspace."
   }
  ]
 },
 {
  "title": "Ask by voice",
  "url": "voice/",
  "group": "Ask a question",
  "sections": [
   {
    "id": "listen-to-a-question",
    "title": "Listen to a question",
    "text": "Press ⌃ ⌥ L Control Option L , or Listen on the toolbar. Let the interviewer ask. After a short pause, Cuewell answers. Say the first line, then read the rest as it is written. Press ⌃ ⌥ L Control Option L again to stop listening. In a hurry? Press ⌃ ⌥ N Control Option N to get the answer without waiting for the pause."
   },
   {
    "id": "who-is-heard",
    "title": "Who is heard",
    "text": "On macOS 14.2 or later and on Windows, Cuewell hears the interviewer through your computer's audio, so headphones work. Your own words are added to the conversation, but on their own they never start an answer. Speak a question before the interviewer is heard, as when you try Cuewell, and the toolbar says so, with Answer mic . It answers your microphone until you stop listening. On Windows, Cuewell hears only the speaker or headphones chosen in Windows' sound settings. Choose the same one in Zoom or Teams. On Linux, everything comes through the microphone. On an older macOS, set Interviewer is heard through to Microphone and use speakers."
   },
   {
    "id": "if-it-heard-the-wrong-words",
    "title": "If it heard the wrong words",
    "text": "Choose the pencil next to the question in the answer window, fix the words and ask again. This is a new question and uses credits."
   },
   {
    "id": "settings-that-help",
    "title": "Settings that help",
    "text": "Open Settings > Voice . Setting What it does Pause before answering How long Cuewell waits after the last word Interviewer is heard through Computer audio or Microphone Test computer audio Plays a short tone and tells you if it was heard Capture Answer after a pause, or only when you start and stop it yourself Voice understands English. Audio stays on your computer. Only the text is sent. Keys are shown for macOS. On Windows and Linux, ⌃ and ⌘ are Ctrl, ⌥ is Alt, and ⌫ is Backspace."
   }
  ]
 },
 {
  "title": "Ask with a screenshot",
  "url": "screenshot/",
  "group": "Ask a question",
  "sections": [
   {
    "id": "take-one",
    "title": "Take one",
    "text": "Put the problem on your screen. Keep the mouse pointer on that screen. Press ⌃ ⌥ S Control Option S . The answer starts with a line to say and the approach. The code, complexity and edge cases follow. It captures the whole screen under your pointer. Close anything private first."
   },
   {
    "id": "problem-longer-than-one-screen",
    "title": "Problem longer than one screen",
    "text": "Press ⌃ ⌥ W Control Option W to add the screen. Nothing is asked yet, and it costs nothing. Add Screen in the toolbar's More menu does the same. Scroll down, or open the failing test. Add that screen too if you need three. Press ⌃ ⌥ S Control Option S on the last one. Cuewell takes that screen, reads all of them in order and gives one answer. The toolbar shows how many screens are added. Clear there forgets them. One question takes up to 3 screens: 2 added ones and the last. Added screens wait up to 10 minutes. They are never saved to your disk. Only a screenshot sends them. A typed or spoken question does not. If the question fails, they are kept, so you can try again."
   },
   {
    "id": "get-the-right-language",
    "title": "Get the right language",
    "text": "Cuewell uses the language the interviewer asked for, then the one you picked on the toolbar. If you never picked one, it uses the one on the screen, or C++. You can pick C++, C, Python, Java or JavaScript. Fixing or explaining code on the screen stays in that code's language."
   },
   {
    "id": "add-a-hint-with-your-voice",
    "title": "Add a hint with your voice",
    "text": "If you are listening, Cuewell also uses what was just said, such as \"use constant space\". So you can talk and then take the screenshot."
   },
   {
    "id": "credits",
    "title": "Credits",
    "text": "A screenshot question uses 2 credits, with one screen or three. Keys are shown for macOS. On Windows and Linux, ⌃ and ⌘ are Ctrl, ⌥ is Alt, and ⌫ is Backspace."
   }
  ]
 },
 {
  "title": "Ask in chat",
  "url": "chat/",
  "group": "Ask a question",
  "sections": [
   {
    "id": "ask-a-question",
    "title": "Ask a question",
    "text": "Press ⌃ ⌥ M Control Option M to open the chat. Type your question. Press Enter to send it. Shift + Enter starts a new line."
   },
   {
    "id": "follow-up",
    "title": "Follow up",
    "text": "Chat remembers the conversation, including what was asked by voice. Try short follow-ups such as \"make it shorter\" or \"now in Java\"."
   },
   {
    "id": "start-fresh",
    "title": "Start fresh",
    "text": "Press ⌃ ⌥ ⇧ ⌫ Control Option Shift Delete to clear the conversation. Do this between interviews, so old questions don't affect new answers. Keys are shown for macOS. On Windows and Linux, ⌃ and ⌘ are Ctrl, ⌥ is Alt, and ⌫ is Backspace."
   }
  ]
 },
 {
  "title": "Shape your answers",
  "url": "answers/",
  "group": "Answers and windows",
  "sections": [
   {
    "id": "interview-mode",
    "title": "Interview mode",
    "text": "Auto works out the type of each question. If a whole round is one type, pick it on the toolbar. Mode Best for Auto Mixed rounds. Start here Coding Data structures and algorithms Technical Concepts and theory System design Architecture questions Behavioral \"Tell me about a time\" questions HR Salary, notice period and fit"
   },
   {
    "id": "speed-or-accuracy",
    "title": "Speed or accuracy",
    "text": "Open Settings > Account > Answer mode . Both use the same credits. Super fast Speed Fast with thinking Accuracy With Super fast , a screenshot still gets a brief think, so the answer is right."
   },
   {
    "id": "answer-length",
    "title": "Answer length",
    "text": "Open Settings > General > Answer length . Auto keeps most voice answers short. Stories, design questions, and typed and screenshot questions get more detail. You can also choose Short, Standard or Detailed."
   },
   {
    "id": "get-another-answer",
    "title": "Get another answer",
    "text": "Try again asks the same question once more. It shows the credits first. ⌃ ⌥ A Control Option A brings back the last answer. This is free. ⌃ ⌥ X Control Option X stops the answer being written."
   },
   {
    "id": "go-back-to-an-earlier-question",
    "title": "Go back to an earlier question",
    "text": "The answer window keeps your last 50 questions until you clear the conversation or quit. Press ⌃ ⌥ B Control Option B to go back, and ⌃ ⌥ ⇧ B Control Option Shift B to go forward. The arrows at the top of the window do the same, and Newest takes you straight back. This is free, and it changes nothing for the next question. A new question always shows at once. Keys are shown for macOS. On Windows and Linux, ⌃ and ⌘ are Ctrl, ⌥ is Alt, and ⌫ is Backspace."
   }
  ]
 },
 {
  "title": "Move, hide and fade windows",
  "url": "windows/",
  "group": "Answers and windows",
  "sections": [
   {
    "id": "the-keys-to-know",
    "title": "The keys to know",
    "text": "Keys What happens ⌃ ⌥ H Control Option H Hide or show every window ⌃ ⌥ P Control Option P Turn click-through on or off ⌃ ⌥ PgDn Control Option Page Down Scroll down an answer that is too long for its window ⌃ ⌥ PgUp Control Option Page Up Scroll it back up ⌃ ⌥ B Control Option B Go back to the question before ⌃ ⌥ ⇧ B Control Option Shift B Go forward again, up to the newest question ⌃ ⌥ , Control Option Comma Make the answer and chat more see-through ⌃ ⌥ . Control Option Period Make them less see-through See every shortcut"
   },
   {
    "id": "click-through",
    "title": "Click-through",
    "text": "With click-through on, your clicks go to the app under Cuewell. You can keep an answer over your editor and still type and click there. Turn it off to use Cuewell's own buttons again. The mouse wheel goes to the app under Cuewell too. To scroll a long answer, press ⌃ ⌥ PgDn Control Option Page Down and ⌃ ⌥ PgUp Control Option Page Up . On a Mac laptop, Page Down is Fn and the down arrow, and Page Up is Fn and the up arrow."
   },
   {
    "id": "text-size",
    "title": "Text size",
    "text": "In Settings > Privacy & appearance , choose how big answers are: Small, Normal, Large or Extra large. It changes the answer window and the chat at once, code included."
   },
   {
    "id": "move-and-resize",
    "title": "Move and resize",
    "text": "Drag the toolbar or a window's title bar. The answer window opens next to the toolbar and takes the size each answer needs. Except on Windows, drag its edge to choose the size each answer starts from. Cuewell remembers that size, and where you leave the toolbar and chat. On Windows , the answer and chat windows can't be resized by their edge. On Linux , windows can't be made see-through. Keys are shown for macOS. On Windows and Linux, ⌃ and ⌘ are Ctrl, ⌥ is Alt, and ⌫ is Backspace."
   }
  ]
 },
 {
  "title": "Privacy and screen sharing",
  "url": "privacy/",
  "group": "Answers and windows",
  "sections": [
   {
    "id": "what-a-screen-share-shows",
    "title": "What a screen share shows",
    "text": "System Cuewell windows macOS and Windows Hidden from most screen sharing and recording Linux Always visible Some browser-based sharing, call apps and recorders can still show them. The menu bar or tray icon is always visible, and so is your screen to anyone looking at it. Test it first. Start a call with a friend, share your screen, and ask what they see."
   },
   {
    "id": "where-your-data-goes",
    "title": "Where your data goes",
    "text": "Audio stays on your computer. Only the text is sent. Questions, screenshots and interview context go through the Cuewell server to Anthropic, which writes the answer. The Cuewell server does not store them. Anthropic keeps them for a limited time. Your email, credits and purchases are kept so your account works. The privacy policy has the full list."
   },
   {
    "id": "use-it-where-it-is-allowed",
    "title": "Use it where it is allowed",
    "text": "Cuewell is made for practice, mock interviews and conversations where AI help is allowed. Many employers don't allow it in live interviews. Check the rules first."
   }
  ]
 },
 {
  "title": "Credits and plans",
  "url": "credits/",
  "group": "Account and help",
  "sections": [
   {
    "id": "what-a-question-uses",
    "title": "What a question uses",
    "text": "What you ask Credits A question, typed or spoken 1 A question with a screenshot, or up to 3 screens together 2 Very long inputs, such as a long resume and job description 2 more The toolbar shows how many you have left. It turns amber when you have fewer than 4."
   },
   {
    "id": "buy-a-pack",
    "title": "Buy a pack",
    "text": "Open Settings > Account , or choose the credits on the toolbar. Pick a pack. Pay by UPI in your browser. Credits arrive a few seconds later. If they don't show up, choose Refresh . See the packs under Pricing ."
   },
   {
    "id": "interview-pass",
    "title": "Interview Pass",
    "text": "When it is on sale, you also find the Interview Pass under Settings > Account : one price for up to 150 questions in 24 hours, without counting credits. A question is a question: typed, spoken or a screenshot, short or long. It starts by itself with your first question after you buy it, any time in the next 30 days. While it lasts, your credits stay as they are. After it, questions use credits again. The toolbar shows the questions and the time left."
   },
   {
    "id": "use-a-code",
    "title": "Use a code",
    "text": "Type it under Settings > Account > Promo code and choose Redeem ."
   },
   {
    "id": "when-credits-come-back",
    "title": "When credits come back",
    "text": "If an answer fails, or you stop it before any words appear, and it still used credits, email ankitdx245@gmail.com and we'll add them back. Bought credits never expire. Promo credits expire on the date shown. Packs can't be refunded once bought. If you were charged twice, or your credits never arrived, see the refund policy ."
   }
  ]
 },
 {
  "title": "Fix a problem",
  "url": "troubleshooting/",
  "group": "Account and help",
  "sections": [
   {
    "id": "screenshots-don-t-work-on-macos",
    "title": "Screenshots don't work on macOS",
    "text": "Open System Settings > Privacy & Security > Screen & System Audio Recording . Turn on Cuewell, then restart it. Already on? This can happen after an update. Remove Cuewell from the list with – , add it again with + , and restart it."
   },
   {
    "id": "the-answer-talks-about-a-black-screen",
    "title": "The answer talks about a black screen",
    "text": "Your screen was locked or asleep. Unlock it and take the screenshot again."
   },
   {
    "id": "the-interviewer-isn-t-heard",
    "title": "The interviewer isn't heard",
    "text": "Open Settings > Voice and set Interviewer is heard through to Computer audio . Choose Test computer audio . On macOS, allow Cuewell under Screen & System Audio Recording > System Audio Recording Only , then restart it. On Windows, choose the same speaker in Zoom or Teams as in Windows' sound settings. If the toolbar says Mic only , Cuewell can't hear the computer's audio yet. On a Mac, it needs macOS 14.2 or later."
   },
   {
    "id": "the-listen-button-is-missing",
    "title": "The Listen button is missing",
    "text": "Open Settings > Voice . It says why voice does not work here, and has a button to download it again if it is missing."
   },
   {
    "id": "voice-won-t-download",
    "title": "Voice won't download",
    "text": "Check your connection and choose Retry . Some office and college networks block the download. Another network, such as a phone hotspot, works once and for good."
   },
   {
    "id": "a-shortcut-does-nothing",
    "title": "A shortcut does nothing",
    "text": "Another app is using those keys. Open Settings > Shortcuts , choose Change and press new ones."
   },
   {
    "id": "my-own-words-get-answered",
    "title": "My own words get answered",
    "text": "Set Interviewer is heard through to Computer audio . With Microphone , everything it hears can be a question."
   },
   {
    "id": "credits-are-missing-after-a-payment",
    "title": "Credits are missing after a payment",
    "text": "Choose Refresh under Settings > Account . Still missing? Contact us with the email you signed in with."
   },
   {
    "id": "still-stuck",
    "title": "Still stuck?",
    "text": "Choose Help > Report a Problem… , or write to us ."
   }
  ]
 }
];

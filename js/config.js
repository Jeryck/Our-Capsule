/* ------------------------------------------------------------------
   config.js — everything personal lives here.
   Edit this file to change names, wording and questions.
   (Photos, audio and the love letter get their own entries in later phases.)
------------------------------------------------------------------- */
window.CAPSULE_CONFIG = {
  title: "A Little Message From My Heart",
  recipientName: "My Love",          // shown on the welcome screen
  fromName: "Jeryck",                    // signature
  welcome: {
    eyebrow: "A time capsule, just for you",
    invitation: "Something I've been keeping safe is waiting for you. Break the seal when you're ready.",
    button: "Break the seal"
  },
  voice: {
    eyebrow: "For your ears only",
    title: "A voice message, sealed just for you",
    hint: "Tap the envelope to open it",
    caption: "Find a quiet moment. Press play, and close your eyes for a minute.",
    continueLabel: "Open the letter",
    // Put your audio file in assets/audio/ using one of these names (first one found is used),
    // or list your own path(s) here. The Voice Studio (studio.html) tells you exactly what to do.
    src: [
      "assets/audio/voice-message.mp3",
      "assets/audio/voice-message.m4a",
      "assets/audio/voice-message.wav",
      "assets/audio/voice-message.webm",
      "assets/audio/voice-message.ogg"
    ],
    // While you're building: also play the preview you saved from the Voice Studio on THIS device.
    allowLocalPreview: true
  },
  letter: {
    // !! SAMPLE TEXT: replace the greeting, paragraphs, closing and signature with your own words,
    // then set sample to false. (While it is true, the browser console reminds you.)
    sample: false,
    eyebrow: "Written by hand, kept for you",
    title: "A letter, sealed with love",
    hint: "Tap the seal to open it",
    greeting: "My dearest love,",
    paragraphs: [
      "I just wanted to write this letter to remind you how much I love you, I love the way you laugh, the way you listen, the way you rants, the way you make ordinary moments feel like something worth keeping. With you, even the quiet days feel like an amazing days.",
      "I made this because I want to record all our memories so that we can recall when we're getting old.",
      "So here's to us: to the mornings, the late nights, and every beautiful moment still waiting for us."
    ],
    closing: "Forever and always,",
    signature: "",              // leave empty to use fromName above
    continueLabel: "See our photographs"
  },
  gallery: {
    eyebrow: "Moments we kept",
    title: "Our photographs",
    hint: "Swipe through, and tap a photo to look closer",
    continueLabel: "One last thing",
    // Put your photos in assets/photos/ (about 1600px on the long side is plenty) and list them here, in order:
    //   { src: "assets/photos/01.jpg", caption: "Our first trip", date: "April 2026" },
    photos: [
      { src: "assets/photos/5.jpg", caption: "Our first picture together and Graduation ko pa", date: "January 2023" },
      { src: "assets/photos/2.jpg", caption: "The day you said \"YES\"", date: "December 16, 2023" },
      { src: "assets/photos/10.jpeg" },
      { src: "assets/photos/8.jpg" },
      { src: "assets/photos/4.jpg" },
      { src: "assets/photos/7.jpg" },
      { src: "assets/photos/9.jpg" },
      { src: "assets/photos/6.jpg", caption: "This place, this day", date: "February 2024" },
      { src: "assets/photos/16.jpeg", caption: "First Hiking natin hehe", date: "March 2024" },
      { src: "assets/photos/18.jpeg" },
      { src: "assets/photos/13.jpeg", caption: "1st Concert kay TJ" },
      { src: "assets/photos/12.jpeg", caption: "2nd hiking natin but Mt. Ulap next Pulag naman us" },
      { src: "assets/photos/17.jpg", caption: "First beach nating dalawa eto kahit di tayo nag swimming" },
      { src: "assets/photos/23.jpg" },
      { src: "assets/photos/14.jpeg", caption: "Your Graduation" },
      { src: "assets/photos/22.jpg", caption: "Family Picture eme" },
      { src: "assets/photos/11.jpeg", caption: "First Manila Trip natin. Talagang dinayo mo pa ako here hehe" },
      { src: "assets/photos/15.jpeg" },
      { src: "assets/photos/20.jpeg", caption: "Best beach ever. Super and duper enjoy ako here kahit bitin sa araw hehe." },
      { src: "assets/photos/19.jpg" },
      { src: "assets/photos/1.jpg" },
      { src: "assets/photos/3.jpg" },
      { src: "assets/photos/21.jpg" },
      { src: "assets/photos/24.jpg" },
      { src: "assets/photos/25.jpg" },
    ]
  },
  reactions: {
    // Asked BEFORE anything is recorded. Nothing starts until she presses one of the buttons.
    enabled: true,
    eyebrow: "Before we begin",
    title: "Would you like to share your reactions?",
    lede: "I'd love to keep not only your answers, but how it feels to discover this. Only if you want to.",
    points: [
      "Nothing starts until you press a button below, and your browser will ask for permission first.",
      "A badge with a timer stays on screen the whole time, so you always know when it's recording.",
      "You can pause, mute, turn the camera off or stop whenever you like.",
      "At the very end, when you press Done, your answers and recordings are sent to me and kept safe."
    ],
    stopAfterEndingMs: 6000   // after the final message, keep recording this long, then stop automatically
  },
  // The last page before the closing message. Pressing "Done" automatically sends everything to the backend.
  review: {
    eyebrow: "",
    title: "Happy 3rd Anniversary, My Love",
    lede: "Thank you for sharing this little piece of my heart with me.",
    fine: "When you press Done, your answers and anything you chose to record are sent to me and kept safe.",
    sendLabel: "Done",
    localLabel: "Done"
  },
  // Where the finished capsule is sent: the Google Apps Script web app you deploy from backend/Code.gs (see DEPLOY.md).
  // Leave url empty to test without a backend: the capsule is then only kept on this device, and the page says so.
  backend: {
    url: "https://script.google.com/macros/s/AKfycbywD5zhQ4ogetjYibAInilxliJK8niDhyCRB7x8ZUPgsOC-63ADVyiVEuOmCI9-DiK4/exec",
    chunkBytes: 1310720,                        // 1.25 MB per piece (must be a multiple of 256 KB)
    retryDelaysMs: [1500, 4000, 10000, 20000],  // waits before each automatic retry
    requestTimeoutMs: 90000
  },
  questions: [
    { id: "q1", prompt: "What is your favorite memory of us so far?",            placeholder: "Write it the way you remember it…" },
    { id: "q2", prompt: "What's one small thing I do that makes you smile?",     placeholder: "Even the tiny things count…" },
    { id: "q3", prompt: "What scares you the most about the future, and how can we support each other through it?",   	placeholder: "Career changes, family milestones…" },
    { id: "q4", prompt: "What do you hope we are still doing when we're older?", placeholder: "Tell future us…" },
    { id: "q5", prompt: "What kind of parent do you want to be (if any)?", placeholder: "Just tell…" }
  ],
  ending: {
    title: "Let's open this again when we're older.",
    subtitle: "Every word, every moment, kept safe under the same stars."
  }
};
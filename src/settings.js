/* Shared defaults — loaded by background, content script, popup and options. */
var TLD_DEFAULTS = {
  // Language & style
  style: 'spoken',            // spoken | formal | tanglish
  subtitleScript: 'tamil',    // tamil | tanglish | both
  showSubs: true,
  subSize: 24,
  hideOriginalCaptions: true,

  // Engines
  translator: 'auto',         // auto | gemini | openai | google
  tts: 'google-free',         // google-free | browser | gcloud | elevenlabs | openai

  // API keys / models (stored locally in your browser only)
  geminiKey: '',
  geminiModel: 'gemini-2.5-flash',
  geminiRpm: 0,               // requests/minute limit; 0 = auto-detect from Google's quota errors
  openaiKey: '',
  openaiModel: 'gpt-4o-mini',
  openaiTtsModel: 'gpt-4o-mini-tts',
  openaiVoice: 'nova',
  openaiSttModel: 'gpt-4o-mini-transcribe',
  gcloudKey: '',
  gcloudVoice: 'ta-IN-Wavenet-A',
  elevenKey: '',
  elevenVoice: '21m00Tcm4TlvDq8ikWAM',
  elevenModel: 'eleven_multilingual_v2',
  browserVoice: '',

  // Audio & sync
  duck: 0.2,                  // original video volume while the dub speaks (0–1)
  dubVolume: 1,
  baseRate: 1.05,
  maxRate: 1.45,              // max speed-up to fit a dub line into its time slot
  smartSync: true,            // slow the video slightly when the dub falls behind
  waitForDub: true,           // pause briefly if the next Tamil line isn't ready yet
  lookahead: 150,             // seconds of captions translated ahead of playback

  // Live Listen (videos without captions)
  liveListen: true,
  liveChunk: 6000,

  autoStart: false,           // auto-dub YouTube videos

  // Words that must never be translated (comma or newline separated)
  keepTerms:
    'PyTorch, torch, torchvision, nn, train, test, validate, validation, predict, prediction, fine-tune, run, output, input, file, folder, data, parameter, weights, TensorFlow, Keras, NumPy, Pandas, Matplotlib, scikit-learn, Jupyter, notebook, Python, JavaScript, TypeScript, Java, C++, C#, Rust, Go, React, Node.js, Next.js, HTML, CSS, SQL, API, SDK, CLI, GPU, CPU, TPU, CUDA, RAM, AI, ML, LLM, GPT, ChatGPT, Claude, Gemini, transformer, tensor, model, dataset, DataLoader, batch, epoch, training, inference, neural network, layer, Conv2d, CNN, RNN, LSTM, attention, embedding, token, gradient, backpropagation, optimizer, Adam, SGD, loss, accuracy, learning rate, overfitting, MNIST, function, class, object, method, variable, loop, array, list, dictionary, string, integer, float, boolean, import, library, framework, package, pip, conda, install, terminal, command, code, debug, bug, compile, deploy, server, database, cloud, AWS, Azure, Docker, Kubernetes, Git, GitHub, Linux, Windows, VS Code, Chrome, YouTube, Google, Microsoft, Apple, Android, iPhone, app, website, browser, URL, Wi-Fi, Bluetooth, USB, laptop, mobile, online, download, upload, subscribe, like, share, comment'
};

function tldGetSettings() {
  return new Promise((resolve) => chrome.storage.local.get(TLD_DEFAULTS, resolve));
}

function tldKeepTermList(s) {
  return String(s.keepTerms || '')
    .split(/[,\n]/)
    .map((t) => t.trim())
    .filter(Boolean);
}

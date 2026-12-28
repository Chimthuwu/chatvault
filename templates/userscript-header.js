// ==UserScript==
// @name         ChatVault — Export any LLM chat (MD / PDF / ZIP)
// @namespace    https://github.com/Chimthuwu/chatvault
// @version      3.8.0
// @updateURL    https://raw.githubusercontent.com/Chimthuwu/chatvault/main/userscripts/chatvault.user.js
// @downloadURL  https://raw.githubusercontent.com/Chimthuwu/chatvault/main/userscripts/chatvault.user.js
// @description  Vertical ChatVault sidebar with agent handoff, ChatGPT archive and beautify, exports, and automatic continuation retrieval.
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_xmlhttpRequest
// @connect      googleusercontent.com
// @connect      google.com
// @connect      oaiusercontent.com
// @connect      chatgpt.com
// @connect      claude.ai
// @connect      grok.com
// @connect      x.ai
// @connect      twimg.com
// @connect      *
// @match        https://app.devin.ai/*
// @match        https://chatgpt.com/*
// @match        https://chat.openai.com/*
// @match        https://claude.ai/*
// @match        https://gemini.google.com/*
// @match        https://g.co/*
// @match        https://grok.com/*
// @match        https://x.com/*
// @match        https://chat.deepseek.com/*
// @match        https://perplexity.ai/*
// @match        https://www.perplexity.ai/*
// @match        https://copilot.microsoft.com/*
// @match        https://www.bing.com/chat/*
// @match        https://chat-vault.pages.dev/*
// @match        https://*.chat-vault.pages.dev/*
// @noframes
// @run-at       document-idle
// ==/UserScript==

(function () {
  const script = document.currentScript;
  const apiBase = (script?.dataset.apiBase || window.location.origin).replace(/\/+$/, "");
  const title = script?.dataset.title || "Ask us anything";
  const subtitle = script?.dataset.subtitle || "AI assistant + quick callback";

  const style = document.createElement("style");
  style.textContent = `
    .aiw-launcher {
      position: fixed;
      right: 20px;
      bottom: 20px;
      width: 58px;
      height: 58px;
      border: 0;
      border-radius: 50%;
      background: #146c94;
      color: white;
      box-shadow: 0 14px 30px rgba(20, 33, 61, .25);
      cursor: pointer;
      z-index: 2147483000;
      font: 700 24px/1 Arial, sans-serif;
    }

    .aiw-panel {
      position: fixed;
      right: 20px;
      bottom: 92px;
      width: min(380px, calc(100vw - 32px));
      height: min(620px, calc(100vh - 120px));
      display: none;
      flex-direction: column;
      overflow: hidden;
      border: 1px solid #d9e2ec;
      border-radius: 8px;
      background: white;
      box-shadow: 0 24px 70px rgba(20, 33, 61, .24);
      z-index: 2147483000;
      font-family: Arial, sans-serif;
    }

    .aiw-panel.aiw-open { display: flex; }

    .aiw-header {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 10px;
      align-items: start;
      padding: 16px;
      background: #146c94;
      color: white;
    }

    .aiw-title { font-size: 16px; font-weight: 700; margin: 0 0 4px; }
    .aiw-subtitle { font-size: 13px; opacity: .9; margin: 0; }

    .aiw-close {
      width: 32px;
      height: 32px;
      border: 1px solid rgba(255,255,255,.35);
      border-radius: 6px;
      background: rgba(255,255,255,.12);
      color: white;
      cursor: pointer;
      font: 700 22px/1 Arial, sans-serif;
    }

    .aiw-messages {
      flex: 1;
      padding: 14px;
      overflow: auto;
      background: #f7f9fb;
    }

    .aiw-msg {
      max-width: 84%;
      margin: 0 0 10px;
      padding: 10px 12px;
      border-radius: 8px;
      font-size: 14px;
      line-height: 1.45;
      white-space: pre-wrap;
    }

    .aiw-user {
      margin-left: auto;
      background: #146c94;
      color: white;
    }

    .aiw-bot {
      background: white;
      color: #14213d;
      border: 1px solid #e3e8ef;
    }

    .aiw-lead {
      display: none;
      gap: 8px;
      padding: 12px;
      border-top: 1px solid #e3e8ef;
      background: white;
    }

    .aiw-lead.aiw-show { display: grid; }

    .aiw-lead input,
    .aiw-input input {
      width: 100%;
      box-sizing: border-box;
      border: 1px solid #ccd6e0;
      border-radius: 6px;
      padding: 10px;
      font: 14px Arial, sans-serif;
    }

    .aiw-lead button,
    .aiw-input button {
      border: 0;
      border-radius: 6px;
      padding: 10px 12px;
      background: #f6b17a;
      color: #14213d;
      font-weight: 700;
      cursor: pointer;
    }

    .aiw-input {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 8px;
      padding: 12px;
      border-top: 1px solid #e3e8ef;
      background: white;
    }

    @media (max-width: 520px) {
      .aiw-panel {
        right: 12px;
        bottom: 84px;
        width: calc(100vw - 24px);
      }
    }
  `;
  document.head.appendChild(style);

  const panel = document.createElement("section");
  panel.className = "aiw-panel";
  panel.innerHTML = `
    <header class="aiw-header">
      <div>
        <p class="aiw-title">${escapeHtml(title)}</p>
        <p class="aiw-subtitle">${escapeHtml(subtitle)}</p>
      </div>
      <button class="aiw-close" type="button" aria-label="Close chat">×</button>
    </header>
    <div class="aiw-messages" aria-live="polite"></div>
    <form class="aiw-lead">
      <input name="name" autocomplete="name" placeholder="Your name">
      <input name="phone" autocomplete="tel" placeholder="Phone or WhatsApp">
      <input name="email" autocomplete="email" placeholder="Email optional">
      <button type="submit">Request callback</button>
    </form>
    <form class="aiw-input">
      <input name="message" autocomplete="off" placeholder="Ask a question..." required>
      <button type="submit">Send</button>
    </form>
  `;

  const launcher = document.createElement("button");
  launcher.className = "aiw-launcher";
  launcher.type = "button";
  launcher.setAttribute("aria-label", "Open chat");
  launcher.textContent = "?";

  document.body.append(panel, launcher);

  const messages = panel.querySelector(".aiw-messages");
  const chatForm = panel.querySelector(".aiw-input");
  const leadForm = panel.querySelector(".aiw-lead");
  const closeButton = panel.querySelector(".aiw-close");

  launcher.addEventListener("click", () => {
    panel.classList.toggle("aiw-open");
    if (!messages.dataset.started) {
      addMessage("bot", "Hi! Aap website ke baare mein kuch bhi pooch sakte hain. Agar callback chahiye ho to contact details share kar dena.");
      messages.dataset.started = "true";
    }
  });

  closeButton.addEventListener("click", () => {
    panel.classList.remove("aiw-open");
  });

  chatForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = chatForm.elements.message;
    const message = input.value.trim();
    if (!message) return;
    input.value = "";
    addMessage("user", message);
    const pending = addMessage("bot", "Thinking...");

    try {
      const response = await fetch(`${apiBase}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, pageUrl: window.location.href })
      });
      const data = await response.json();
      pending.textContent = data.answer || "Sorry, answer nahi mil paya.";
      if (data.leadIntent) leadForm.classList.add("aiw-show");
    } catch {
      pending.textContent = "Connection issue aa raha hai. Please thodi der baad try karein.";
    }
  });

  leadForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(leadForm);
    const payload = Object.fromEntries(formData.entries());
    payload.pageUrl = window.location.href;
    payload.source = "website-chatbot";

    try {
      const response = await fetch(`${apiBase}/api/lead`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (!response.ok) throw new Error("Lead failed");
      leadForm.reset();
      leadForm.classList.remove("aiw-show");
      addMessage("bot", "Thanks! Team aapko jaldi contact karegi.");
    } catch {
      addMessage("bot", "Lead save nahi ho payi. Please phone/email check karke phir try karein.");
    }
  });

  function addMessage(type, text) {
    const message = document.createElement("p");
    message.className = `aiw-msg aiw-${type}`;
    message.textContent = text;
    messages.appendChild(message);
    messages.scrollTop = messages.scrollHeight;
    return message;
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#039;"
    })[char]);
  }
})();

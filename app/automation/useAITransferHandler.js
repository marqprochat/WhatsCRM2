const axios = require("axios");
const { GoogleGenerativeAI } = require("@google/generative-ai");

function extractText(msg) {
  let ctx = msg?.msgContext;
  if (typeof ctx === "string") {
    try {
      ctx = JSON.parse(ctx);
    } catch {
      return ctx;
    }
  }
  if (!ctx || typeof ctx !== "object") return "";
  return (
    ctx?.text?.body ||
    ctx?.body ||
    ctx?.caption ||
    ctx?.image?.caption ||
    ctx?.video?.caption ||
    ctx?.document?.caption ||
    ctx?.interactive?.body?.text ||
    ctx?.button?.text ||
    (msg?.type ? `[${msg.type}]` : "")
  );
}

function buildMessages(systemPrompt, conversationArr) {
  const messages = [];
  if (systemPrompt) {
    messages.push({ role: "system", content: systemPrompt });
  }
  for (const msg of conversationArr || []) {
    const text = extractText(msg);
    if (!text) continue;
    const role = msg.route === "INCOMING" ? "user" : "assistant";
    messages.push({ role, content: String(text) });
  }
  return messages;
}

function sanitizeToolName(id, idx) {
  const clean = String(id || `fn_${idx}`).replace(/[^a-zA-Z0-9_-]/g, "_");
  return clean.slice(0, 64) || `fn_${idx}`;
}

async function handleOpenAICompatible(baseUrl, config, conversationArr, defaultModel) {
  const apiKey = config?.apiKey;
  if (!apiKey) {
    return { success: false, message: "AI API key is required" };
  }

  const model = config?.model?.id || config?.model || defaultModel;
  const temperature =
    typeof config?.temperature === "number" ? config.temperature : 0.7;
  const max_tokens = Number(config?.maxTokens) || 1000;
  const messages = buildMessages(
    config?.systemPrompt || "You are a helpful AI assistant.",
    conversationArr,
  );

  const payload = {
    model,
    messages,
    temperature,
    max_tokens,
  };

  const fnMap = new Map();
  if (
    config?.aiTask?.active &&
    Array.isArray(config?.aiTask?.functions) &&
    config.aiTask.functions.length > 0
  ) {
    payload.tools = config.aiTask.functions.map((fn, idx) => {
      const name = sanitizeToolName(fn.name || fn.id, idx);
      fnMap.set(name, fn.id);
      return {
        type: "function",
        function: {
          name,
          description: fn.description || fn.name || "Trigger workflow action",
          parameters: { type: "object", properties: {} },
        },
      };
    });
  }

  const response = await axios.post(baseUrl, payload, {
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    timeout: 60000,
  });

  const choice = response.data?.choices?.[0]?.message;
  const toolCall = choice?.tool_calls?.[0];
  if (toolCall?.function?.name && fnMap.has(toolCall.function.name)) {
    return {
      success: true,
      data: {
        function: [{ id: fnMap.get(toolCall.function.name) }],
      },
    };
  }

  const text = choice?.content?.trim();
  if (!text) {
    return { success: false, message: "Empty response from AI provider" };
  }

  return { success: true, data: { message: text } };
}

async function handleGemini(config, conversationArr) {
  const apiKey = config?.apiKey;
  if (!apiKey) {
    return { success: false, message: "Gemini API key is required" };
  }

  const modelId = config?.model?.id || config?.model || "gemini-2.5-flash";
  const genAI = new GoogleGenerativeAI(apiKey);
  const modelOptions = {
    model: modelId,
    systemInstruction: config?.systemPrompt || "You are a helpful AI assistant.",
    generationConfig: {
      temperature:
        typeof config?.temperature === "number" ? config.temperature : 0.7,
      maxOutputTokens: Number(config?.maxTokens) || 1000,
    },
  };

  const fnMap = new Map();
  if (
    config?.aiTask?.active &&
    Array.isArray(config?.aiTask?.functions) &&
    config.aiTask.functions.length > 0
  ) {
    modelOptions.tools = [
      {
        functionDeclarations: config.aiTask.functions.map((fn, idx) => {
          const name = sanitizeToolName(fn.name || fn.id, idx);
          fnMap.set(name, fn.id);
          return {
            name,
            description: fn.description || fn.name || "Trigger workflow action",
          };
        }),
      },
    ];
  }

  const model = genAI.getGenerativeModel(modelOptions);
  const contents = [];
  for (const msg of conversationArr || []) {
    const text = extractText(msg);
    if (!text) continue;
    contents.push({
      role: msg.route === "INCOMING" ? "user" : "model",
      parts: [{ text: String(text) }],
    });
  }

  if (contents.length === 0) {
    contents.push({ role: "user", parts: [{ text: "Hello" }] });
  }

  const result = await model.generateContent({ contents });
  const resp = result.response;
  const calls =
    typeof resp.functionCalls === "function" ? resp.functionCalls() : null;
  if (calls?.length > 0 && fnMap.has(calls[0].name)) {
    return {
      success: true,
      data: {
        function: [{ id: fnMap.get(calls[0].name) }],
      },
    };
  }

  const text = resp.text()?.trim();
  if (!text) {
    return { success: false, message: "Empty response from Gemini" };
  }

  return { success: true, data: { message: text } };
}

async function aiTransferHandler(config, conversationArr = []) {
  try {
    const providerId = String(
      config?.provider?.id || config?.provider || "openai",
    ).toLowerCase();

    if (providerId === "gemini") {
      return await handleGemini(config, conversationArr);
    }

    if (providerId === "deepseek") {
      return await handleOpenAICompatible(
        "https://api.deepseek.com/v1/chat/completions",
        config,
        conversationArr,
        "deepseek-chat",
      );
    }

    if (providerId === "velix") {
      return await handleOpenAICompatible(
        "https://api.usevelix.com/v1/chat/completions",
        config,
        conversationArr,
        "claude_4_6_sonnet",
      );
    }

    return await handleOpenAICompatible(
      "https://api.openai.com/v1/chat/completions",
      config,
      conversationArr,
      "gpt-4.1",
    );
  } catch (err) {
    const errMsg =
      err?.response?.data?.error?.message || err?.message || "AI request failed";
    console.error("[AI Transfer Error]", errMsg);
    return { success: false, message: `AI error: ${errMsg}` };
  }
}

module.exports = { aiTransferHandler };

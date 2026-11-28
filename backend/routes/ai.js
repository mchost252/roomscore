/**
 * AI Routes — Task Assistant
 *
 * POST /api/ai/task-assist     → Generate structured AI note for a task
 * POST /api/ai/check-vagueness → Check if a task title needs clarification
 */

const express = require('express');
const router = express.Router();
const { generateTaskNote, detectVagueness } = require('../services/aiService');
const { protect } = require('../middleware/auth');
const { prisma } = require('../config/database');
const { Readable } = require('stream');
const jwt = require('jsonwebtoken');

// ---------------------------------------------------------------------------
// Rate limiting (simple in-memory — per user, 20 AI calls per hour)
// ---------------------------------------------------------------------------
const rateLimitMap = new Map(); // userId → { count, resetAt }

function checkRateLimit(userId) {
  const now = Date.now();
  const entry = rateLimitMap.get(userId);

  if (!entry || now > entry.resetAt) {
    rateLimitMap.set(userId, { count: 1, resetAt: now + 60 * 60 * 1000 });
    return true;
  }

  if (entry.count >= 20) return false;

  entry.count += 1;
  return true;
}

function buildLocalTaskContext(timeZone, locale) {
  const safeTimeZone = typeof timeZone === 'string' && timeZone.length <= 80 ? timeZone : 'UTC';
  const safeLocale = typeof locale === 'string' && locale.length <= 35 ? locale : 'en';
  const now = new Date();
  let resolvedTimeZone = 'UTC';
  let resolvedLocale = 'en';

  try {
    new Intl.DateTimeFormat(resolvedLocale, { timeZone: safeTimeZone }).format(now);
    resolvedTimeZone = safeTimeZone;
  } catch (_) {}

  try {
    new Intl.DateTimeFormat(safeLocale).format(now);
    resolvedLocale = safeLocale;
  } catch (_) {}

  return {
    currentTime: now.toISOString(),
    currentDateTime: new Intl.DateTimeFormat(resolvedLocale, {
      dateStyle: 'full',
      timeStyle: 'short',
      timeZone: resolvedTimeZone,
    }).format(now),
    locale: resolvedLocale,
    timeZone: resolvedTimeZone,
  };
}

router.post('/agent', protect, async (req, res, next) => {
  const upstreamBaseUrl = process.env.AI_AGENT_URL;
  const agentSecret = process.env.AI_AGENT_JWT_SECRET;
  if (!upstreamBaseUrl || !agentSecret || Buffer.byteLength(agentSecret, 'utf8') < 32) {
    return res.status(503).json({
      success: false,
      message: 'AI chat is temporarily unavailable',
      code: 'AI_AGENT_NOT_CONFIGURED',
    });
  }
  if (!Array.isArray(req.body?.messages) || req.body.messages.length > 50) {
    return res.status(400).json({ success: false, message: 'A valid chat message history is required' });
  }
  if (!checkRateLimit(req.user.id)) {
    return res.status(429).json({
      success: false,
      message: 'AI rate limit reached. Try again in an hour.',
      retryAfter: 3600,
    });
  }

  const trimmedBaseUrl = upstreamBaseUrl.replace(/\/+$/, '');
  const url = trimmedBaseUrl.endsWith('/api/chat') ? trimmedBaseUrl : `${trimmedBaseUrl}/api/chat`;
  const agentToken = jwt.sign(
    { id: req.user.id },
    process.env.AI_AGENT_JWT_SECRET,
    { expiresIn: '2m', issuer: 'krios-api', audience: 'krios-ai-agent' },
  );
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 120_000);

  try {
    const upstream = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${agentToken}`,
        'Content-Type': 'application/json',
        Accept: req.get('accept') || 'text/event-stream',
      },
      body: JSON.stringify({
        ...req.body,
        userId: req.user.id,
        userName: req.user.username,
      }),
      signal: controller.signal,
    });

    res.status(upstream.status);
    for (const header of ['content-type', 'cache-control', 'x-vercel-ai-ui-message-stream']) {
      const value = upstream.headers.get(header);
      if (value) res.set(header, value);
    }
    res.set('X-Accel-Buffering', 'no');

    if (!upstream.body) return res.end();
    Readable.fromWeb(upstream.body).on('error', error => {
      if (res.headersSent) res.destroy(error);
      else next(error);
    }).pipe(res);
    res.on('close', () => controller.abort());
  } catch (error) {
    if (error.name === 'AbortError') {
      if (!res.headersSent) {
        return res.status(504).json({ success: false, message: 'AI chat timed out' });
      }
      return res.end();
    }
    next(error);
  } finally {
    clearTimeout(timeout);
  }
});

// ---------------------------------------------------------------------------
// POST /api/ai/check-vagueness
// Quick local check — no AI call, instant response
// ---------------------------------------------------------------------------
router.post('/check-vagueness', protect, (req, res) => {
  const { taskTitle } = req.body;

  if (!taskTitle || typeof taskTitle !== 'string') {
    return res.status(400).json({ error: 'taskTitle is required' });
  }

  try {
    const result = detectVagueness(taskTitle.trim());
    return res.json(result);
  } catch {
    console.error('[AI] Vagueness check failed');
    return res.status(500).json({ error: 'Failed to analyze task' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/ai/task-assist
// Generate a full structured AI note for a task
// ---------------------------------------------------------------------------
router.post('/task-assist', protect, async (req, res) => {
  const userId = req.user.id;
  const {
    taskTitle,
    taskType,
    priority,
    clarifications = {},
    taskId,
    dueDate,
    localContext = {},
    notesContext = '',
  } = req.body;

  if (!taskTitle || typeof taskTitle !== 'string') {
    return res.status(400).json({ error: 'taskTitle is required' });
  }

  // Rate limit check
  if (!checkRateLimit(userId)) {
    return res.status(429).json({
      error: 'AI rate limit reached. Try again in an hour.',
      retryAfter: 3600,
    });
  }

  try {
    // Fetch user preference profile from DB if available
    let userProfile = {};
    try {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { aiProfile: true },
      });
      if (user?.aiProfile) {
        userProfile = typeof user.aiProfile === 'string'
          ? JSON.parse(user.aiProfile)
          : user.aiProfile;
      }
    } catch (_) {
      // aiProfile field may not exist yet — that's fine
    }

    console.log('[AI] Generating task note');

    const note = await generateTaskNote({
      taskTitle: taskTitle.trim(),
      taskType,
      priority,
      clarifications,
      userProfile,
      dueDate,
      notesContext,
      localContext: buildLocalTaskContext(
        localContext.timeZone || req.user.timezone,
        localContext.locale,
      ),
    });

    // Optionally store the note against the task if taskId provided
    if (taskId) {
      try {
        await prisma.personalTask.update({
          where: { id: taskId, userId },
          data: { aiNote: JSON.stringify(note) },
        });
      } catch (_) {
        // aiNote field may not exist yet — ignore, note still returned
      }
    }

    return res.json({ success: true, note });
  } catch (err) {
    console.error('[AI] task-assist failed:', err.code || 'UNKNOWN');

    // Missing key / provider not configured
    // aiService throws err.code = 'NO_API_KEY'
    if (err.code === 'NO_API_KEY' || err.message?.includes('Missing GEMINI_API_KEY')) {
      return res.status(503).json({
        error: 'AI service not configured. Please add GEMINI_API_KEY on the server.',
        code: 'NO_API_KEY',
      });
    }

    // Gemini/OpenAI auth issues
    if (err.message?.includes('API key') || err.message?.includes('401') || err.message?.includes('403')) {
      return res.status(503).json({
        error: 'AI service not configured. Please add your API key.',
        code: 'NO_API_KEY',
      });
    }

    return res.status(500).json({ error: 'AI generation failed. Please try again.' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/ai/update-profile
// Update the user's AI preference profile (called from mobile after task completion)
// ---------------------------------------------------------------------------
router.post('/update-profile', protect, async (req, res) => {
  const userId = req.user.id;
  const { preferences } = req.body;

  if (!preferences || typeof preferences !== 'object') {
    return res.status(400).json({ error: 'preferences object required' });
  }

  try {
    // Merge with existing profile
    let existing = {};
    try {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { aiProfile: true },
      });
      if (user?.aiProfile) {
        existing = typeof user.aiProfile === 'string'
          ? JSON.parse(user.aiProfile)
          : user.aiProfile;
      }
    } catch (_) {}

    const merged = { ...existing, ...preferences, updatedAt: new Date().toISOString() };

    await prisma.user.update({
      where: { id: userId },
      data: { aiProfile: JSON.stringify(merged) },
    });

    return res.json({ success: true });
  } catch (err) {
    console.error('[AI] update-profile failed:', err.code || 'UNKNOWN');
    // Silently succeed even if DB update fails — not critical
    return res.json({ success: true });
  }
});

// ---------------------------------------------------------------------------
// POST /api/ai/chat
// Real conversational AI with full user context
// ---------------------------------------------------------------------------
router.post('/chat', protect, async (req, res) => {
  const userId = req.user.id;
  const { message, history = [] } = req.body;

  if (!message || typeof message !== 'string') {
    return res.status(400).json({ error: 'message is required' });
  }

  if (!checkRateLimit(userId)) {
    return res.status(429).json({
      error: 'AI rate limit reached. Try again in an hour.',
      retryAfter: 3600,
    });
  }

  try {
    // Fetch user data for context
    let userName = 'there';
    let userProfile = {};
    let pendingTasks = [];
    let completedCount = 0;

    try {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { username: true, aiProfile: true },
      });
      if (user) {
        userName = user.name || user.username || 'there';
        if (user.aiProfile) {
          userProfile = typeof user.aiProfile === 'string'
            ? JSON.parse(user.aiProfile) : user.aiProfile;
        }
      }

      const tasks = await prisma.personalTask.findMany({
        where: { userId },
        select: { id: true, title: true, priority: true, taskType: true, dueDate: true, isCompleted: true },
        orderBy: { createdAt: 'desc' },
        take: 30,
      });

      pendingTasks = tasks.filter(t => !t.isCompleted).slice(0, 15);
      completedCount = tasks.filter(t => t.isCompleted).length;
    } catch (error) {
      console.error('[AI] chat context unavailable:', error.code || 'UNKNOWN');
      return res.status(503).json({
        success: false,
        error: 'AI_CONTEXT_UNAVAILABLE',
        message: 'AI chat is temporarily unavailable. Please try again shortly.',
      });
    }

    // Build system prompt with full user context
    const localContext = buildLocalTaskContext(req.user.timezone, req.user.locale);

    const taskListText = pendingTasks.length > 0
      ? pendingTasks.map((t, i) =>
          `${i + 1}. "${t.title}" [${t.priority || 'medium'} priority, ${t.taskType || 'one-time'}${t.dueDate ? ', due ' + new Date(t.dueDate).toLocaleDateString() : ''}]`
        ).join('\n')
      : 'No pending tasks right now.';

    const profileText = Object.keys(userProfile).length > 0
      ? JSON.stringify(userProfile, null, 2) : 'No profile data yet.';

    const systemPrompt = `You are Krios AI — a smart, warm, personal productivity assistant inside the Krios app.
You are talking to ${userName}. The user's current local date and time is ${localContext.currentDateTime} (${localContext.timeZone}).

WHAT YOU KNOW ABOUT ${userName.toUpperCase()}:
- Pending tasks (${pendingTasks.length}):
${taskListText}
- Completed tasks: ${completedCount}
- Learned preferences: ${profileText}

YOUR PERSONALITY:
- Warm, direct, and smart — like a brilliant friend who knows your habits
- Keep replies SHORT (2–4 sentences) unless asked for detail
- Be proactive — notice patterns, offer suggestions, don't just answer
- Never say "I'm just an AI" — you're Krios, their personal assistant
- Use their name naturally but not every message

TASK CREATION:
When the user wants to create a task (any phrasing like "add", "remind me", "I need to", "set a task", "can you create"), extract ALL details you can from their message and return a taskSuggestion JSON object.
Extract:
- title: the task name (required)
- priority: "low" | "medium" | "high" | "urgent" (default "medium")
- taskType: "daily" | "weekly" | "one-time" (default "one-time")
- bucket: category label (e.g. "health", "work", "reading", "personal")
- dueDate: ISO date string if they mention a date/day
- dueTime: "HH:MM" 24h format if they mention a time
- notes: any extra context from their message

RESPONSE FORMAT:
Always reply with valid JSON:
{
  "reply": "your conversational response here",
  "taskSuggestion": null
}
OR if creating a task:
{
  "reply": "your conversational response confirming what you understood",
  "taskSuggestion": {
    "title": "...",
    "priority": "medium",
    "taskType": "one-time",
    "bucket": "...",
    "dueDate": "...",
    "dueTime": "...",
    "notes": "..."
  }
}

IMPORTANT: Only return valid JSON. No markdown. No extra text.`;

    // Build conversation history for context (last 20 messages)
    const historyMessages = (history || []).slice(-20).map((m) => ({
      role: m.role === 'user' ? 'user' : 'model',
      parts: [{ text: m.text }],
    }));

    let aiResponse;

    if (process.env.AI_PROVIDER === 'openai') {
      // OpenAI path
      const openaiHistory = history.slice(-20).map((m) => ({
        role: m.role === 'user' ? 'user' : 'assistant',
        content: m.text,
      }));

      const body = {
        model: 'gpt-4o-mini',
        messages: [
          { role: 'system', content: systemPrompt },
          ...openaiHistory,
          { role: 'user', content: message },
        ],
        temperature: 0.8,
        max_tokens: 512,
        response_format: { type: 'json_object' },
      };

      const resp = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        },
        body: JSON.stringify(body),
      });

      if (!resp.ok) throw new Error(`OpenAI error: ${resp.status}`);
      const data = await resp.json();
      aiResponse = JSON.parse(data.choices[0].message.content);

    } else {
      // Gemini path (default)
      const preferredModel = process.env.GEMINI_MODEL || 'gemini-1.5-flash-latest';
      const modelFallbacks = [
        preferredModel,
        'gemini-2.0-flash',
        'gemini-1.5-flash-latest',
        'gemini-1.5-pro-latest',
      ].filter((v, i, a) => !!v && a.indexOf(v) === i);

      const callModel = async (model) => {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${process.env.GEMINI_API_KEY}`;

        const contents = [
          ...historyMessages,
          { role: 'user', parts: [{ text: message }] },
        ];

        const body = {
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents,
          generationConfig: {
            temperature: 0.8,
            maxOutputTokens: 512,
            responseMimeType: 'application/json',
          },
        };

        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });

        if (!resp.ok) {
          const errText = await resp.text();
          const err = new Error(`Gemini error ${resp.status}: ${errText}`);
          // @ts-ignore
          err.httpStatus = resp.status;
          throw err;
        }

        const data = await resp.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!text) throw new Error('Gemini returned empty response');

        // Safe parse (Gemini sometimes wraps JSON in markdown)
        const raw = text.trim();
        const trimmed = raw.startsWith('```')
          ? raw.replace(/^```(json)?/i, '').replace(/```$/i, '').trim()
          : raw;
        const first = trimmed.indexOf('{');
        const last = trimmed.lastIndexOf('}');
        const jsonStr = (first !== -1 && last !== -1 && last > first) ? trimmed.slice(first, last + 1) : trimmed;
        return JSON.parse(jsonStr);
      };

      let lastErr;
      for (const m of modelFallbacks) {
        try {
          aiResponse = await callModel(m);
          break;
        } catch (e) {
          lastErr = e;
          if (e.httpStatus && e.httpStatus !== 404) throw e;
        }
      }
      if (!aiResponse && lastErr) throw lastErr;
    }

    // Validate response shape
    const reply = aiResponse?.reply || "I'm here! What would you like to do?";
    const taskSuggestion = aiResponse?.taskSuggestion || null;

    return res.json({ success: true, reply, taskSuggestion });

  } catch (err) {
    console.error('[AI] chat failed:', err.code || 'UNKNOWN');

    if (err.code === 'NO_API_KEY' || err.message?.includes('Missing GEMINI_API_KEY')) {
      return res.status(503).json({
        error: 'AI not configured. Add GEMINI_API_KEY on the server.',
        code: 'NO_API_KEY',
      });
    }

    if (err.message?.includes('API key') || err.message?.includes('401') || err.message?.includes('403')) {
      return res.status(503).json({
        error: 'AI not configured. Add your API key.',
        code: 'NO_API_KEY',
      });
    }

    return res.status(503).json({
      success: false,
      error: 'AI_PROVIDER_UNAVAILABLE',
      message: 'AI chat is temporarily unavailable. Please try again shortly.',
    });
  }
});

module.exports = router;

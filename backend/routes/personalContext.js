const express = require('express');
const router = express.Router();
const { prisma } = require('../config/database');
const { protect } = require('../middleware/auth');

const INTENTION_STATUSES = new Set(['active', 'paused', 'archived']);
const RADAR_STATUSES = new Set(['active', 'snoozed', 'completed', 'dismissed']);
const IMPORTANCE = new Set(['low', 'normal', 'high']);

const normalize = (value) => String(value || '')
  .toLowerCase()
  .replace(/[^a-z0-9\s]/g, '')
  .replace(/\s+/g, ' ')
  .trim();

const asDate = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
};

function emit(req, event, payload) {
  req.app.get('io')?.to(`user:${req.user.id}`).emit(event, payload);
}

async function ownedIntention(userId, id) {
  return prisma.intention.findFirst({ where: { id, userId } });
}

async function ownedRadar(userId, id) {
  return prisma.radarItem.findFirst({ where: { id, userId } });
}

// @route GET /api/personal-context
// Lightweight Home/AI snapshot. It deliberately avoids task-like progress scores.
router.get('/', protect, async (req, res, next) => {
  try {
    const now = new Date();
    const [intentions, radar] = await Promise.all([
      prisma.intention.findMany({
        where: { userId: req.user.id, status: 'active' },
        orderBy: { updatedAt: 'desc' },
        take: 12,
      }),
      prisma.radarItem.findMany({
        where: {
          userId: req.user.id,
          OR: [
            { status: 'active' },
            { status: 'snoozed', remindAfter: { lte: now } },
          ],
        },
        include: { intention: { select: { id: true, title: true, status: true } } },
        orderBy: [{ importance: 'desc' }, { updatedAt: 'desc' }],
        take: 12,
      }),
    ]);
    res.json({ success: true, intentions, radar });
  } catch (error) { next(error); }
});

router.get('/intentions', protect, async (req, res, next) => {
  try {
    const status = req.query.status;
    const intentions = await prisma.intention.findMany({
      where: { userId: req.user.id, ...(status && INTENTION_STATUSES.has(status) ? { status } : {}) },
      include: { _count: { select: { radarItems: true, tasks: true } } },
      orderBy: { updatedAt: 'desc' },
    });
    res.json({ success: true, intentions });
  } catch (error) { next(error); }
});

router.post('/intentions', protect, async (req, res, next) => {
  try {
    const { title, description, category, source = 'user', confidence } = req.body || {};
    if (!title || !String(title).trim()) return res.status(400).json({ success: false, message: 'An intention needs a title' });
    const normalizedTitle = normalize(title);
    const existing = await prisma.intention.findMany({
      where: { userId: req.user.id, status: { in: ['active', 'paused'] } },
      orderBy: { updatedAt: 'desc' },
      take: 50,
    });
    const duplicate = existing.find(item => normalize(item.title) === normalizedTitle);
    if (duplicate) return res.json({ success: true, intention: duplicate, duplicate: true });
    const intention = await prisma.intention.create({
      data: {
        userId: req.user.id,
        title: String(title).trim(),
        description: description ? String(description).trim() : null,
        category: category ? String(category).trim() : null,
        source: source === 'ai' ? 'ai' : 'user',
        confidence: typeof confidence === 'number' ? confidence : null,
      },
    });
    emit(req, 'intention:created', { intention });
    res.status(201).json({ success: true, intention, duplicate: false });
  } catch (error) { next(error); }
});

router.put('/intentions/:id', protect, async (req, res, next) => {
  try {
    const existing = await ownedIntention(req.user.id, req.params.id);
    if (!existing) return res.status(404).json({ success: false, message: 'Intention not found' });
    const { title, description, category, status, lastReviewedAt } = req.body || {};
    if (status !== undefined && !INTENTION_STATUSES.has(status)) return res.status(400).json({ success: false, message: 'Invalid intention status' });
    const reviewed = asDate(lastReviewedAt);
    if (reviewed === undefined) return res.status(400).json({ success: false, message: 'Invalid review date' });
    const intention = await prisma.intention.update({
      where: { id: existing.id },
      data: {
        ...(title !== undefined ? { title: String(title).trim() } : {}),
        ...(description !== undefined ? { description: description ? String(description).trim() : null } : {}),
        ...(category !== undefined ? { category: category ? String(category).trim() : null } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(lastReviewedAt !== undefined ? { lastReviewedAt: reviewed } : {}),
      },
    });
    emit(req, 'intention:updated', { intention });
    res.json({ success: true, intention });
  } catch (error) { next(error); }
});

router.delete('/intentions/:id', protect, async (req, res, next) => {
  try {
    const existing = await ownedIntention(req.user.id, req.params.id);
    if (!existing) return res.status(404).json({ success: false, message: 'Intention not found' });
    await prisma.intention.delete({ where: { id: existing.id } });
    emit(req, 'intention:deleted', { intentionId: existing.id });
    res.json({ success: true });
  } catch (error) { next(error); }
});

router.get('/radar', protect, async (req, res, next) => {
  try {
    const status = req.query.status;
    const radar = await prisma.radarItem.findMany({
      where: { userId: req.user.id, ...(status && RADAR_STATUSES.has(status) ? { status } : {}) },
      include: { intention: { select: { id: true, title: true, status: true } } },
      orderBy: [{ importance: 'desc' }, { updatedAt: 'desc' }],
    });
    res.json({ success: true, radar });
  } catch (error) { next(error); }
});

router.post('/radar', protect, async (req, res, next) => {
  try {
    const { title, note, intentionId, importance = 'normal', source = 'user', remindAfter } = req.body || {};
    if (!title || !String(title).trim()) return res.status(400).json({ success: false, message: 'A Radar item needs a title' });
    if (!IMPORTANCE.has(importance)) return res.status(400).json({ success: false, message: 'Invalid importance' });
    if (intentionId && !await ownedIntention(req.user.id, intentionId)) return res.status(404).json({ success: false, message: 'Related intention not found' });
    const reminder = asDate(remindAfter);
    if (reminder === undefined) return res.status(400).json({ success: false, message: 'Invalid reminder date' });
    const existing = await prisma.radarItem.findMany({ where: { userId: req.user.id, status: { in: ['active', 'snoozed'] } }, take: 50 });
    const duplicate = existing.find(item => normalize(item.title) === normalize(title));
    if (duplicate) return res.json({ success: true, radarItem: duplicate, duplicate: true });
    const radarItem = await prisma.radarItem.create({
      data: {
        userId: req.user.id,
        title: String(title).trim(),
        note: note ? String(note).trim() : null,
        intentionId: intentionId || null,
        importance,
        source: source === 'ai' ? 'ai' : 'user',
        // First gentle surface is two hours away unless the user explicitly chose one.
        remindAfter: reminder === null ? new Date(Date.now() + 2 * 60 * 60 * 1000) : reminder,
      },
      include: { intention: { select: { id: true, title: true, status: true } } },
    });
    emit(req, 'radar:created', { radarItem });
    res.status(201).json({ success: true, radarItem, duplicate: false });
  } catch (error) { next(error); }
});

router.put('/radar/:id', protect, async (req, res, next) => {
  try {
    const existing = await ownedRadar(req.user.id, req.params.id);
    if (!existing) return res.status(404).json({ success: false, message: 'Radar item not found' });
    const { title, note, intentionId, importance, status, remindAfter } = req.body || {};
    if (status !== undefined && !RADAR_STATUSES.has(status)) return res.status(400).json({ success: false, message: 'Invalid Radar status' });
    if (importance !== undefined && !IMPORTANCE.has(importance)) return res.status(400).json({ success: false, message: 'Invalid importance' });
    if (intentionId && !await ownedIntention(req.user.id, intentionId)) return res.status(404).json({ success: false, message: 'Related intention not found' });
    const reminder = asDate(remindAfter);
    if (reminder === undefined) return res.status(400).json({ success: false, message: 'Invalid reminder date' });
    const radarItem = await prisma.radarItem.update({
      where: { id: existing.id },
      data: {
        ...(title !== undefined ? { title: String(title).trim() } : {}),
        ...(note !== undefined ? { note: note ? String(note).trim() : null } : {}),
        ...(intentionId !== undefined ? { intentionId: intentionId || null } : {}),
        ...(importance !== undefined ? { importance } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(remindAfter !== undefined ? { remindAfter: reminder } : {}),
      },
      include: { intention: { select: { id: true, title: true, status: true } } },
    });
    emit(req, 'radar:updated', { radarItem });
    res.json({ success: true, radarItem });
  } catch (error) { next(error); }
});

router.post('/radar/:id/snooze', protect, async (req, res, next) => {
  try {
    const existing = await ownedRadar(req.user.id, req.params.id);
    if (!existing) return res.status(404).json({ success: false, message: 'Radar item not found' });
    const until = asDate(req.body?.until) || new Date(Date.now() + 4 * 60 * 60 * 1000);
    if (until <= new Date()) return res.status(400).json({ success: false, message: 'Snooze time must be in the future' });
    const radarItem = await prisma.radarItem.update({ where: { id: existing.id }, data: { status: 'snoozed', remindAfter: until } });
    emit(req, 'radar:updated', { radarItem });
    res.json({ success: true, radarItem });
  } catch (error) { next(error); }
});

router.post('/radar/:id/:action(complete|dismiss)', protect, async (req, res, next) => {
  try {
    const existing = await ownedRadar(req.user.id, req.params.id);
    if (!existing) return res.status(404).json({ success: false, message: 'Radar item not found' });
    const status = req.params.action === 'complete' ? 'completed' : 'dismissed';
    const radarItem = await prisma.radarItem.update({ where: { id: existing.id }, data: { status, remindAfter: null } });
    emit(req, 'radar:updated', { radarItem });
    res.json({ success: true, radarItem });
  } catch (error) { next(error); }
});

router.post('/radar/:id/convert-to-task', protect, async (req, res, next) => {
  try {
    const radar = await ownedRadar(req.user.id, req.params.id);
    if (!radar) return res.status(404).json({ success: false, message: 'Radar item not found' });
    if (radar.taskId) {
      const task = await prisma.personalTask.findFirst({ where: { id: radar.taskId, userId: req.user.id } });
      if (task) return res.json({ success: true, task, radarItem: radar, converted: false });
    }
    const task = await prisma.personalTask.create({
      data: { userId: req.user.id, title: radar.title, description: radar.note || null, intentionId: radar.intentionId || null, taskType: 'one-time' },
    });
    const radarItem = await prisma.radarItem.update({ where: { id: radar.id }, data: { taskId: task.id, status: 'completed', remindAfter: null } });
    emit(req, 'personal_task:created', { task });
    emit(req, 'radar:updated', { radarItem });
    res.status(201).json({ success: true, task, radarItem, converted: true });
  } catch (error) { next(error); }
});

module.exports = router;

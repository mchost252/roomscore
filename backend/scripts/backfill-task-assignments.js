/**
 * One-time backfill: give every room task that has NO assignment rows an
 * accepted assignment for the room owner.
 *
 * Why: task creation never wrote a RoomTaskAssignment for the creator, so the
 * creator was reported as a "spectator" everywhere and their own tasks were
 * filtered out of their Home plan. Creation paths are fixed; this repairs the
 * rows that already exist.
 *
 * Usage: node scripts/backfill-task-assignments.js
 * Safe to re-run (idempotent).
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env.local') });
require('dotenv').config();

const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function main() {
  const tasks = await prisma.roomTask.findMany({
    select: { id: true, roomId: true, assignments: { select: { id: true } } },
  });

  const orphans = tasks.filter(task => task.assignments.length === 0);
  console.log(`Room tasks total: ${tasks.length}`);
  console.log(`Tasks with no assignment: ${orphans.length}`);

  if (orphans.length === 0) {
    console.log('Nothing to backfill.');
    return;
  }

  const roomOwnerByRoom = new Map();
  const rows = [];

  for (const task of orphans) {
    if (!roomOwnerByRoom.has(task.roomId)) {
      const room = await prisma.room.findUnique({
        where: { id: task.roomId },
        select: { ownerId: true },
      });
      roomOwnerByRoom.set(task.roomId, room?.ownerId || null);
    }
    const ownerId = roomOwnerByRoom.get(task.roomId);
    if (!ownerId) continue;
    rows.push({ taskId: task.id, userId: ownerId, status: 'accepted', assignedBy: ownerId });
  }

  if (rows.length === 0) {
    console.log('No resolvable room owners for the orphaned tasks.');
    return;
  }

  // No skipDuplicates: unsupported on SQLite. Orphans are unique by
  // definition, and the unique (taskId, userId) index guards re-runs.
  const result = await prisma.roomTaskAssignment.createMany({ data: rows });
  console.log(`Created ${result.count} assignment(s).`);
}

main()
  .catch(() => {
    console.error('Task assignment backfill failed');
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

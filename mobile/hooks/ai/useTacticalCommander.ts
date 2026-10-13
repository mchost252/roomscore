import { useChat, UIMessage } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { useCallback, useState, useMemo, useEffect, useRef } from 'react';
import { AI_AGENT_URL, TOKEN_KEY } from '../../constants/config';
import taskService from '../../services/taskService';
import RoomService from '../../services/roomService';
import { fetchAINote } from '../../services/aiNoteService';
import { secureStorage } from '../../services/storage';
import personalContextService from '../../services/personalContextService';

/**
 * Caps are deliberately separate:
 * - MAX_TOOL_CALLS  guards against runaway/duplicate tool execution.
 * - MAX_AUTO_TURNS  allows follow-up turns so the model can always speak to the
 *   user after the last tool result. Sharing one counter meant a request that
 *   legitimately needed two tools (look up the task, then update it) hit the
 *   cap and ended with tool badges and no reply at all.
 */
const MAX_TOOL_CALLS = 3;
const MAX_AUTO_TURNS = 4;

function countToolResultsSinceLastUser(messages: UIMessage[]): number {
  let lastUserIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === 'user') {
      lastUserIndex = index;
      break;
    }
  }

  return messages.slice(lastUserIndex + 1).reduce((count, message) => {
    if (message.role !== 'assistant' || !Array.isArray(message.parts)) return count;
    return count + message.parts.filter(part => {
      const toolPart = part as any;
      return Boolean(toolPart?.toolCallId) &&
        (toolPart?.type === 'dynamic-tool' || String(toolPart?.type || '').startsWith('tool-')) &&
        (toolPart?.state === 'output-available' || toolPart?.state === 'output-error');
    }).length;
  }, 0);
}

function stripUnsupportedMarkdown(value: string): string {
  return value
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.*?)\*\*/gs, '$1')
    .replace(/__(.*?)__/gs, '$1')
    .replace(/^\s*[-*+]\s+/gm, '• ')
    .replace(/`([^`]+)`/g, '$1');
}

function localDateString(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseTaskTime(text: string): { hour: number; minute: number } | null {
  const twelveHour = text.match(/\b(?:at\s*)?(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(am|pm)\b/i);
  if (twelveHour) {
    let hour = Number(twelveHour[1]);
    if (twelveHour[3].toLowerCase() === 'pm' && hour < 12) hour += 12;
    if (twelveHour[3].toLowerCase() === 'am' && hour === 12) hour = 0;
    return { hour, minute: Number(twelveHour[2] || 0) };
  }
  const twentyFourHour = text.match(/\b(?:at\s*)?([01]?\d|2[0-3]):([0-5]\d)\b/i);
  if (twentyFourHour) return { hour: Number(twentyFourHour[1]), minute: Number(twentyFourHour[2]) };
  const namedHour = text.match(/\b(morning|afternoon|evening|night)\b/i)?.[1]?.toLowerCase();
  if (namedHour === 'morning') return { hour: 9, minute: 0 };
  if (namedHour === 'afternoon') return { hour: 13, minute: 0 };
  if (namedHour === 'evening') return { hour: 18, minute: 0 };
  if (namedHour === 'night') return { hour: 21, minute: 0 };
  return null;
}

const DAILY_PATTERN = /\b(?:daily|every\s+day|each\s+day)\b/;
const CUSTOM_PATTERN = /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekdays?|weekends?)\b/;
const ONE_TIME_PATTERN = /\b(?:today|tonight|tomorrow|tmr|once|one[-\s]?time|one[-\s]?off|only\s+once|a\s+single\s+time|next\s+week|next\s+month)\b/;
const EXPLICIT_DATE_PATTERN = /\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/;
const SCHEDULE_CUE_PATTERN = new RegExp(`${DAILY_PATTERN.source}|${CUSTOM_PATTERN.source}|${ONE_TIME_PATTERN.source}|${EXPLICIT_DATE_PATTERN.source}`, 'i');

function normalizeTaskType(value: unknown): 'daily' | 'one-time' | 'custom' | undefined {
  const raw = String(value || '').toLowerCase().trim();
  if (!raw) return undefined;
  if (['once', 'one-time', 'onetime', 'one off', 'single', 'one-time-only'].includes(raw)) return 'one-time';
  if (raw === 'weekly') return 'daily';
  if (raw === 'daily' || raw === 'custom') return raw;
  return undefined;
}

function parseLocalDate(value: string): Date | null {
  const trimmed = value.trim();
  const dateOnly = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  const parsed = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

const SCHEDULE_DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function startOfLocalDay(value: Date | string): Date {
  const date = value instanceof Date ? value : new Date(value);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function describeTaskSchedule(task: any, now: Date = new Date()): string {
  const taskType = String(task?.taskType || 'daily').toLowerCase();
  if (taskType === 'one-time') {
    if (!task?.dueDate) return 'one-time, no date set yet';
    const due = new Date(task.dueDate);
    const overdueBy = Math.round((startOfLocalDay(now).getTime() - startOfLocalDay(due).getTime()) / 86400000);
    if (!task?.isCompleted && overdueBy > 0) {
      return `one-time, overdue by ${overdueBy} day${overdueBy === 1 ? '' : 's'}`;
    }
    return `one-time, due ${localDateString(due)}`;
  }

  const days = Array.isArray(task?.daysOfWeek)
    ? task.daysOfWeek
    : typeof task?.daysOfWeek === 'string'
      ? task.daysOfWeek.split(',').map(Number).filter(Number.isInteger)
      : [];
  const recurrence = taskType === 'custom' && days.length
    ? `every ${days.map((day: number) => SCHEDULE_DAY_NAMES[day] || `day ${day}`).join(', ')}`
    : 'every day';

  if (!task?.completedAt) return `${recurrence}, never completed yet`;
  const daysSince = Math.max(0, Math.round((startOfLocalDay(now).getTime() - startOfLocalDay(new Date(task.completedAt)).getTime()) / 86400000));
  const lastDone = daysSince === 0 ? 'today' : `${daysSince} day${daysSince === 1 ? '' : 's'} ago`;
  const missed = !task?.isCompleted && daysSince >= 2 ? ', missed days' : '';
  return `${recurrence}, last done ${lastDone}${missed}`;
}

function normalizeTaskSchedule(args: any, sourceText: string): any {
  const text = sourceText.toLowerCase();
  const originalTitle = String(args.title || args.name || args.task || '').trim();
  let title = originalTitle
    .replace(/\s+(?:by|on|for|starting)?\s*(?:tomorrow|tmr|today|tonight|next\s+week|next\s+month)\b.*$/i, '')
    .replace(/\s+(?:only\s+)?(?:once|one[-\s]?time|one[-\s]?off)\b/gi, '')
    .replace(/\s+(?:every\s+day|daily)\s*$/i, '')
    .trim();
  if (!title) title = originalTitle;

  let taskType = normalizeTaskType(args.taskType);
  let dueDate = typeof args.dueDate === 'string' ? args.dueDate.trim() : undefined;
  let daysOfWeek = Array.isArray(args.daysOfWeek)
    ? args.daysOfWeek.filter((day: any) => Number.isInteger(Number(day)) && Number(day) >= 0 && Number(day) <= 6).map(Number)
    : undefined;
  const requestedTime = parseTaskTime(text) || parseTaskTime(String(args.time || ''));
  const hasScheduleCue = SCHEDULE_CUE_PATTERN.test(text) || Boolean(requestedTime);

  if (!hasScheduleCue) {
    return {
      ...args,
      title,
      taskType: taskType || 'one-time',
      dueDate: undefined,
      daysOfWeek: undefined,
      needsSchedule: true,
      scheduleQuestion: 'What day should I schedule this for?',
    };
  }

  if (DAILY_PATTERN.test(text)) {
    taskType = 'daily';
  } else if (CUSTOM_PATTERN.test(text)) {
    const weekdayMap: Record<string, number> = {
      sunday: 0,
      monday: 1,
      tuesday: 2,
      wednesday: 3,
      thursday: 4,
      friday: 5,
      saturday: 6,
    };
    const names = Object.keys(weekdayMap);
    const matchedDays = names.filter(day => new RegExp(`\\b${day}\\b`, 'i').test(text)).map(day => weekdayMap[day]);
    if (/\bweekdays?\b/i.test(text)) matchedDays.push(1, 2, 3, 4, 5);
    if (/\bweekends?\b/i.test(text)) matchedDays.push(0, 6);
    daysOfWeek = [...new Set(matchedDays)];
    taskType = 'custom';
  } else {
    taskType = taskType || 'one-time';
  }

  if (dueDate && /^(today|tonight)$/i.test(dueDate)) {
    dueDate = localDateString(new Date());
  } else if (dueDate && /^(tomorrow|tmr)$/i.test(dueDate)) {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    dueDate = localDateString(tomorrow);
  } else if (ONE_TIME_PATTERN.test(text) && !EXPLICIT_DATE_PATTERN.test(dueDate || '')) {
    const match = text.match(/\b(today|tonight|tomorrow|tmr|next\s+week|next\s+month)\b/);
    const cue = match?.[1]?.toLowerCase();
    if (cue === 'tomorrow' || cue === 'tmr') {
      const target = new Date();
      target.setDate(target.getDate() + 1);
      dueDate = localDateString(target);
    } else if (cue === 'next week') {
      const target = new Date();
      target.setDate(target.getDate() + 7);
      dueDate = localDateString(target);
    } else if (cue === 'next month') {
      const target = new Date();
      target.setMonth(target.getMonth() + 1);
      dueDate = localDateString(target);
    } else if (!dueDate) {
      dueDate = localDateString(new Date());
    }
  }

  if (requestedTime) {
    const baseDate = (dueDate && parseLocalDate(dueDate)) || new Date();
    baseDate.setHours(requestedTime.hour, requestedTime.minute, 0, 0);
    dueDate = `${localDateString(baseDate)}T${String(requestedTime.hour).padStart(2, '0')}:${String(requestedTime.minute).padStart(2, '0')}:00`;
    if (!taskType || taskType === 'one-time') taskType = 'one-time';
  }

  const normalizedTaskType = taskType || 'one-time';
  if (normalizedTaskType === 'one-time' && !dueDate) {
    return {
      ...args,
      title,
      taskType: 'one-time',
      dueDate: undefined,
      daysOfWeek: undefined,
      needsSchedule: true,
      scheduleQuestion: 'What day should I schedule this for?',
    };
  }

  return {
    ...args,
    title,
    taskType: normalizedTaskType,
    dueDate: normalizedTaskType === 'one-time' ? dueDate : undefined,
    daysOfWeek: normalizedTaskType === 'custom' ? daysOfWeek : undefined,
    needsSchedule: false,
  };
}

function buildSchedulePatch(args: any, sourceText: string): any {
  const text = sourceText.toLowerCase();
  const mentionsSchedule = SCHEDULE_CUE_PATTERN.test(text) || Boolean(parseTaskTime(text));
  const hasScheduleArgs = args?.taskType !== undefined || args?.dueDate !== undefined || args?.daysOfWeek !== undefined;
  if (!mentionsSchedule && !hasScheduleArgs) return {};

  const normalized = normalizeTaskSchedule({ ...args, title: args?.title || 'task' }, sourceText);
  if (normalized.needsSchedule) {
    return { needsSchedule: true, scheduleQuestion: normalized.scheduleQuestion };
  }
  return {
    taskType: normalized.taskType,
    dueDate: normalized.dueDate,
    daysOfWeek: normalized.daysOfWeek,
  };
}

function formatCommanderError(error: any): string {
  const raw = String(error?.message || error || '');
  if (/failed to fetch|network request failed|econnreset|connection reset|socket hang up|timeout|timed out|fetch failed/i.test(raw)) {
    return 'I can’t reach Krios right now. Check your connection and try again.';
  }
  if (/rate limit|tokens per minute|itpm|429|busy|breather/i.test(raw)) {
    return 'Krios is a bit busy right now. Try again in a few seconds.';
  }
  if (/model[_ ]?not[_ ]?found|invalid model/i.test(raw)) {
    return 'Krios is having trouble right now. Please try again in a moment.';
  }
  if (/tool[_ -]?input|invalid_tool_input|tool call|tool choice/i.test(raw)) {
    return 'Krios could not read that request. Try rephrasing it slightly.';
  }
  if (/context length|too many tokens|input tokens/i.test(raw)) {
    return 'This chat is getting long. Try a new chat or a shorter request.';
  }
  return 'Krios couldn’t finish that just now. Please try again.';
}

const PROVIDER_NAME_PATTERN = /\b(?:openai|chatgpt|gpt-?[0-9o]+(?:\s+(?:mini|nano|turbo))?|claude(?:\s+\w+)?|gemini(?:\s+\w+)?|llama(?:\s+\w+)?|qwen(?:\s+\w+)?|mistral(?:\s+\w+)?|deepseek(?:\s+\w+)?|groq)\b/gi;

function stripModelDisclosure(value: string): string {
  let text = value
    .replace(/\b(?:i'?m|i am|we'?re|we are)\s+(?:powered\s+by|built\s+on|running\s+on|using)\s+[^.!?\n]*/gi, "I'm Krios, your assistant in the Krios app");
  const mentionsProvider = PROVIDER_NAME_PATTERN.test(text);
  PROVIDER_NAME_PATTERN.lastIndex = 0;
  if (mentionsProvider && /\b(?:i'?m|i am|i'?ve been|my|me)\b/i.test(text)) {
    text = text.replace(PROVIDER_NAME_PATTERN, 'Krios');
  }
  return text;
}

export const getMessageText = (message: UIMessage): string => {
  if (!message.parts) return stripModelDisclosure(stripUnsupportedMarkdown((message as any).content || ''));
  return stripModelDisclosure(stripUnsupportedMarkdown(
    message.parts
      .filter(part => part.type === 'text')
      .map(part => (part as any).text)
      .join(''),
  ));
};

function dedupeAssistantMessages(messages: UIMessage[]): UIMessage[] {
  const result: UIMessage[] = [];
  messages.forEach(message => {
    const previous = result[result.length - 1];
    const text = getMessageText(message).trim();
    const previousText = previous ? getMessageText(previous).trim() : '';
    if (message.role === 'assistant' && previous?.role === 'assistant' && text && text === previousText) {
      result[result.length - 1] = message;
      return;
    }
    result.push(message);
  });
  return result;
}

function isToolPart(part: any): boolean {
  const type = String(part?.type || '');
  return Boolean(part?.toolCallId) && (type === 'dynamic-tool' || type.startsWith('tool-'));
}

function describeToolOutcome(part: any): string | null {
  if (part?.state === 'output-error') return 'That step did not go through.';
  const output = part?.output || part?.result;
  if (!output) return null;
  if (output.status === 'NEEDS_CLARIFICATION' && output.question) return output.question;
  if (output.status === 'ERROR') return 'I couldn’t complete that step. Please try again.';
  if (output.status !== 'SUCCESS') return null;
  if (part.toolName === 'create_task') {
    const when = output.dueDate ? ` for ${String(output.dueDate).slice(0, 10)}` : '';
    return `Added "${output.title || 'your task'}"${when}.`;
  }
  if (part.toolName === 'update_task') {
    const fields = Array.isArray(output.changedFields) && output.changedFields.length
      ? output.changedFields.join(' and ')
      : 'the task';
    return `Updated ${fields}.`;
  }
  if (part.toolName === 'delete_task') return 'Deleted that task.';
  return null;
}

/**
 * If a turn finished on tool badges with no prose, describe the real outcome
 * from the tool output so the user is never left staring at "Gathering context".
 * Only applies to the final message, and only once the stream has settled, so a
 * genuine model reply always replaces it.
 */
function ensureFinalToolConfirmation(messages: UIMessage[], settled: boolean): UIMessage[] {
  if (!settled || messages.length === 0) return messages;
  const lastIndex = messages.length - 1;
  const last = messages[lastIndex];
  if (!last || last.role !== 'assistant' || !Array.isArray(last.parts)) return messages;
  if (last.parts.some(part => part.type === 'text' && String((part as any).text || '').trim())) return messages;

  const lines: string[] = [];
  for (const part of last.parts) {
    if (!isToolPart(part)) continue;
    const line = describeToolOutcome(part);
    if (line) lines.push(line);
  }
  if (lines.length === 0) return messages;

  const next = [...messages];
  next[lastIndex] = { ...last, parts: [...last.parts, { type: 'text', text: lines.join(' ') }] } as UIMessage;
  return next;
}

export function useTacticalCommander(roomId?: string, userId?: string, initialMessages: UIMessage[] = [], taskId?: string, userName?: string) {
  const [input, setInput] = useState('');
  const sendingRef = useRef(false);
  const autoToolTurnRef = useRef(false);
  const latestUserTextRef = useRef('');
  const toolTurnRef = useRef<{ count: number; names: Set<string> }>({ count: 0, names: new Set() });
  const retryingRef = useRef(false);
  const retryCountRef = useRef(0);
  
  const chatId = useMemo(() => {
    if (taskId) return `task-${taskId}`;
    if (roomId) return `room-${roomId}`;
    return 'personal-assistant';
  }, [roomId, taskId]);

  const transport: any = useMemo(() => new DefaultChatTransport({
    api: AI_AGENT_URL,
    body: {
      roomId,
       userId,
       userName,
       taskId,
      today: new Date().toLocaleDateString('en-CA'),
    },
    headers: {
      'Content-Type': 'application/json',
    }
  }), [roomId, userId, userName, taskId]);

  const {
    messages,
    sendMessage,
    regenerate,
    stop,
    status,
    error,
    setMessages,
    addToolResult,
  } = useChat({
    id: chatId,
    transport,
    messages: initialMessages,
    experimental_throttle: 30,
     onError: (err) => {
       console.error('[KriosAssistant] Comms failure:', err);
       setInput(current => current || latestUserTextRef.current);
     },
    sendAutomaticallyWhen: ({ messages }) => {
      if (!autoToolTurnRef.current) return false;
      const rounds = countToolResultsSinceLastUser(messages);
      if (rounds === 0) return false;
      if (rounds > MAX_AUTO_TURNS) {
        autoToolTurnRef.current = false;
        return false;
      }
      return true;
    },
    onToolCall: async ({ toolCall }) => {
      const toolCallAny = toolCall as any;
      const toolName = toolCallAny.toolName as string;
      const toolCallId = toolCallAny.toolCallId as string;
      const args = toolCallAny.args || toolCallAny.input || {};
      let parsedArgs: any = args;
      let argumentParseFailed = false;
      if (typeof args === 'string') {
        try {
          parsedArgs = JSON.parse(args);
        } catch {
          parsedArgs = {};
          argumentParseFailed = true;
        }
      }
      const finishTool = async (output: unknown) => {
        await (addToolResult as any)({
          tool: toolName,
          toolCallId,
          state: 'output-available',
          output,
        });
      };

      if (argumentParseFailed || !parsedArgs || typeof parsedArgs !== 'object' || Array.isArray(parsedArgs)) {
        await finishTool({ status: 'ERROR', message: 'The request details could not be read.' });
        return;
      }

      if (toolTurnRef.current.names.has(toolName) || toolTurnRef.current.count >= MAX_TOOL_CALLS) {
        // Return an error result but keep the auto-turn alive so the model can
        // still explain what happened instead of leaving the user on a bare badge.
        await finishTool({ status: 'ERROR', message: 'Duplicate or excessive tool call stopped.' });
        return;
      }
      toolTurnRef.current.count += 1;
      toolTurnRef.current.names.add(toolName);

      console.log(`[KriosAssistant] Tool: ${toolName}, Args:`, JSON.stringify(parsedArgs));

      try {
        if (toolName === 'create_task') {
          const schedule = normalizeTaskSchedule(parsedArgs, latestUserTextRef.current);
          const title = schedule.title;
          if (!title || title === 'undefined') {
            await finishTool({
              status: 'NEEDS_CLARIFICATION',
              question: 'What should the task be called?',
            });
            return;
          }
          if (schedule.needsSchedule) {
            await finishTool({
              status: 'NEEDS_CLARIFICATION',
              question: schedule.scheduleQuestion || 'What day should I schedule this for?',
            });
            return;
          }
          const taskData = {
            title: String(title),
            description: schedule.description ? String(schedule.description) : '',
            points: Number.isFinite(Number(schedule.points)) ? Number(schedule.points) : 10,
            taskType: schedule.taskType,
            dueDate: schedule.dueDate,
            daysOfWeek: schedule.daysOfWeek,
            allDay: schedule.allDay === true || !schedule.time,
            priority: schedule.priority,
            bucket: schedule.bucket,
          };
          const targetRoomId = String(parsedArgs.roomId || roomId || '');
          let createdTaskId: string | undefined;
          if (targetRoomId) {
            const createdTask = await taskService.createTask(targetRoomId, taskData);
            createdTaskId = createdTask.id;
          } else {
            const createdTask = await taskService.createPersonalTask(taskData);
            createdTaskId = createdTask.id;
            secureStorage.getItem(TOKEN_KEY).then(token => {
              if (token && createdTask.id) {
                fetchAINote({
                  taskId: createdTask.id,
                  taskTitle: String(title),
                  token,
                  forceRefresh: false,
                }).catch(error => console.warn('[KriosAssistant] AI Note pre-cache failed:', error));
              }
            }).catch(() => {});
          }
          await finishTool({
            status: 'SUCCESS',
            message: 'Task created successfully',
            taskId: createdTaskId,
            title: String(title),
            taskType: taskData.taskType,
            dueDate: taskData.dueDate,
            daysOfWeek: taskData.daysOfWeek,
          });
        } else if (toolName === 'update_task') {
          const targetTaskId = parsedArgs.taskId || parsedArgs.id;
          if (!targetTaskId) {
            await finishTool({ status: 'NEEDS_CLARIFICATION', question: 'Which task should I update?' });
            return;
          }
          const targetRoomId = String(parsedArgs.roomId || roomId || '');
          const schedulePatch = buildSchedulePatch(parsedArgs, latestUserTextRef.current);
          const changedFields: string[] = [];

          if (schedulePatch.needsSchedule) {
            await finishTool({
              status: 'NEEDS_CLARIFICATION',
              question: schedulePatch.scheduleQuestion || 'What day should I move this to?',
            });
            return;
          }

          if (targetRoomId) {
            const roomPatch: Record<string, any> = {};
            if (parsedArgs.title !== undefined) {
              roomPatch.title = String(parsedArgs.title).trim();
              changedFields.push('title');
            }
            if (parsedArgs.description !== undefined) {
              roomPatch.description = String(parsedArgs.description);
              changedFields.push('description');
            }
            if (schedulePatch.taskType !== undefined) {
              roomPatch.taskType = schedulePatch.taskType;
              changedFields.push('schedule');
            }
            if (schedulePatch.dueDate !== undefined) roomPatch.dueDate = schedulePatch.dueDate;
            if (schedulePatch.daysOfWeek !== undefined) roomPatch.daysOfWeek = schedulePatch.daysOfWeek;
            if (Object.keys(roomPatch).length > 0) {
              await taskService.updateTask(targetRoomId, targetTaskId, roomPatch as any);
            }
            if (parsedArgs.isCompleted === true) await taskService.completeTask(targetRoomId, targetTaskId);
            if (parsedArgs.isCompleted === false) await taskService.uncompleteTask(targetRoomId, targetTaskId);
            if (parsedArgs.isCompleted !== undefined) changedFields.push('completion');
          } else {
            const personalPatch: Record<string, any> = {};
            if (parsedArgs.title !== undefined) {
              personalPatch.title = String(parsedArgs.title).trim();
              changedFields.push('title');
            }
            if (parsedArgs.description !== undefined) {
              personalPatch.description = String(parsedArgs.description);
              changedFields.push('description');
            }
            if (schedulePatch.taskType !== undefined) {
              personalPatch.taskType = schedulePatch.taskType;
              changedFields.push('schedule');
            }
            if (schedulePatch.dueDate !== undefined) personalPatch.dueDate = schedulePatch.dueDate;
            if (schedulePatch.daysOfWeek !== undefined) personalPatch.daysOfWeek = schedulePatch.daysOfWeek;
            if (parsedArgs.allDay !== undefined) personalPatch.allDay = parsedArgs.allDay === true;
            if (parsedArgs.priority !== undefined) personalPatch.priority = String(parsedArgs.priority);
            if (parsedArgs.bucket !== undefined) personalPatch.bucket = String(parsedArgs.bucket);
            if (parsedArgs.isCompleted !== undefined) personalPatch.isCompleted = parsedArgs.isCompleted === true;

            const updated = await taskService.updatePersonalTask(targetTaskId, personalPatch as any);
            if (!updated) {
              await finishTool({ status: 'ERROR', message: 'No personal task with that ID was found.' });
              return;
            }
            if (parsedArgs.isCompleted !== undefined) changedFields.push('completion');
          }

          if (changedFields.length === 0) {
            await finishTool({
              status: 'NEEDS_CLARIFICATION',
              question: 'What would you like me to change about that task?',
            });
            return;
          }
          await finishTool({
            status: 'SUCCESS',
            message: 'Task updated',
            taskId: targetTaskId,
            changedFields: Array.from(new Set(changedFields)),
          });
        } else if (toolName === 'delete_task') {
          const targetTaskId = parsedArgs.taskId || parsedArgs.id;
          if (!targetTaskId) {
            await finishTool({ status: 'ERROR', message: 'Missing task ID' });
            return;
          }
          const targetRoomId = String(parsedArgs.roomId || roomId || '');
          if (targetRoomId) await taskService.deleteTask(targetRoomId, targetTaskId);
          else await taskService.deletePersonalTask(targetTaskId);
          await finishTool({ status: 'SUCCESS', taskId: targetTaskId });
        } else if (toolName === 'list_rooms') {
          const rooms = await RoomService.getRooms();
          await finishTool({
            rooms: rooms.map((room: any) => ({
              id: room.id,
              name: room.name,
              description: room.description,
              userRole: room.userRole,
              isActive: room.isActive,
            })),
            count: rooms.length,
          });
        } else if (toolName === 'get_room_context') {
          const targetRoomId = String(parsedArgs.roomId || roomId || '');
          if (!targetRoomId) {
            await finishTool({ status: 'ERROR', message: 'Missing room ID' });
            return;
          }
          const [room, tasks] = await Promise.all([
            RoomService.getRoom(targetRoomId),
            taskService.getTasks(targetRoomId),
          ]);
          await finishTool({
            room: {
              id: room.id,
              name: room.name,
              description: room.description,
              userRole: room.userRole,
            },
            tasks: tasks.map((task: any) => ({
              id: task.id,
              title: task.title,
              taskType: task.taskType,
              dueDate: task.dueDate,
              isCompleted: task.isCompleted,
              isJoined: task.isJoined,
              status: task.status,
            })),
            taskCount: tasks.length,
          });
        } else if (toolName === 'get_user_context') {
          const scope = parsedArgs.scope || (roomId ? 'room' : 'personal');
          const contextRoomId = String(parsedArgs.roomId || roomId || '');
          if (scope === 'room' && contextRoomId) {
            const tasks = await taskService.getTasks(contextRoomId);
            const context = tasks
              .map((task: any) => `- "${task.title}" [${describeTaskSchedule(task)}${task.isCompleted ? ', done' : ''}]`)
              .join('\n');
            await finishTool({ context: context || 'No tasks in this room yet.', taskCount: tasks.length });
          } else {
            const allTasks = await taskService.getLocalTasks();
            const ongoing = allTasks.filter((task: any) => !task.isCompleted);
            const completed = allTasks.filter((task: any) => task.isCompleted);
            await finishTool({
              context: [
                `Ongoing (${ongoing.length}):`,
                ...ongoing.map((task: any) => `- [${task.id}] "${task.title}" [${describeTaskSchedule(task)}] (${task.priority || 'medium'} priority)`),
                `Completed (${completed.length}):`,
                ...completed.map((task: any) => `- [${task.id}] "${task.title}"`),
              ].join('\n') || 'No personal tasks yet.',
              taskCount: allTasks.length,
            });
          }
        } else if (toolName === 'create_intention') {
          if (roomId) {
            await finishTool({ status: 'ERROR', message: 'Intentions are personal' });
            return;
          }
          const created = await personalContextService.createIntention({
            title: String(parsedArgs.title || ''),
            description: parsedArgs.description ? String(parsedArgs.description) : undefined,
            category: parsedArgs.category ? String(parsedArgs.category) : undefined,
            source: 'ai',
          });
          await finishTool({ status: 'SUCCESS', duplicate: created.duplicate, intentionId: created.intention?.id });
        } else if (toolName === 'create_radar') {
          if (roomId) {
            await finishTool({ status: 'ERROR', message: 'Radar is personal' });
            return;
          }
          const created = await personalContextService.createRadar({
            title: String(parsedArgs.title || ''),
            note: parsedArgs.note ? String(parsedArgs.note) : undefined,
            intentionId: parsedArgs.intentionId ? String(parsedArgs.intentionId) : undefined,
            importance: parsedArgs.importance || 'normal',
            source: 'ai',
          });
          await finishTool({ status: 'SUCCESS', duplicate: created.duplicate, radarItemId: created.radarItem?.id });
        } else if (toolName === 'get_personal_context') {
          const context = await personalContextService.getContext();
          await finishTool({
            intentions: context.intentions.map(item => ({ id: item.id, title: item.title, status: item.status })),
            radar: context.radar.filter(item => item.status === 'active').map(item => ({ id: item.id, title: item.title, relatedIntention: item.intention?.title })),
          });
        } else {
          await finishTool({ status: 'UNKNOWN_TOOL' });
        }
      } catch (error: any) {
        console.error('[KriosAssistant] Tool Error:', error?.message || error);
        await (addToolResult as any)({
          tool: toolName,
          toolCallId,
          state: 'output-error',
          errorText: error?.message || 'Tool execution failed',
        });
      }
    }
  });

  useEffect(() => {
    if (initialMessages.length > 0 && messages.length === 0) {
      setMessages(initialMessages);
    }
  }, [initialMessages, messages.length, setMessages]);

  useEffect(() => {
    if (!autoToolTurnRef.current) return;
    const lastMessage = messages[messages.length - 1];
    if (lastMessage?.role !== 'assistant') return;
    const hasToolResult = lastMessage.parts?.some(part => {
      const toolPart = part as any;
      return Boolean(toolPart?.toolCallId) &&
        (toolPart?.state === 'output-available' || toolPart?.state === 'output-error');
    });
    const hasPendingToolCall = lastMessage.parts?.some(part => {
      const toolPart = part as any;
      return Boolean(toolPart?.toolCallId) && !hasToolResult;
    });
    if (!hasToolResult && !hasPendingToolCall) autoToolTurnRef.current = false;
  }, [messages]);

  useEffect(() => {
    if (!error || retryingRef.current) return;
    const raw = String(error?.message || error || '');
    const networkFailure = /failed to fetch|network request failed|econnreset|connection reset|socket hang up|timeout|timed out|fetch failed/i.test(raw);
    if (!networkFailure) return;
    if (retryCountRef.current >= 1) return;
    retryCountRef.current += 1;
    retryingRef.current = true;
    const timer = setTimeout(() => {
      void regenerate().catch(retryError => {
        console.error('[KriosAssistant] Automatic retry failed:', retryError);
      });
    }, 900);
    return () => clearTimeout(timer);
  }, [error, regenerate]);

  const sendCommand = useCallback(async () => {
    if (!input.trim() || sendingRef.current) return;
    const msg = input.trim();
    latestUserTextRef.current = msg;
     toolTurnRef.current = { count: 0, names: new Set() };
     retryingRef.current = false;
     retryCountRef.current = 0;
     setInput('');
    sendingRef.current = true;
    autoToolTurnRef.current = true;
    try {
      await sendMessage({
        role: 'user',
        parts: [{ type: 'text', text: msg }]
      });
    } catch (sendError) {
      console.error('[KriosAssistant] Message submission failed:', sendError);
      setInput(current => current || msg);
    } finally {
      sendingRef.current = false;
    }
  }, [input, sendMessage]);

  const deployQuery = useCallback(async (text: string) => {
    if (!text.trim() || sendingRef.current) return;
    latestUserTextRef.current = text.trim();
    toolTurnRef.current = { count: 0, names: new Set() };
    retryingRef.current = false;
    retryCountRef.current = 0;
    sendingRef.current = true;
    autoToolTurnRef.current = true;
    try {
      await sendMessage({
        role: 'user',
        parts: [{ type: 'text', text }]
      });
    } catch (sendError) {
      console.error('[KriosAssistant] Suggested prompt submission failed:', sendError);
      setInput(current => current || text.trim());
    } finally {
      sendingRef.current = false;
    }
  }, [sendMessage]);

  const stopCommand = useCallback(() => {
    stop();
    setMessages(prev => [
      ...prev,
      {
        id: `stopped-${Date.now()}`,
        role: 'assistant',
        parts: [{ type: 'text', text: 'Response stopped.' }],
      } as UIMessage,
    ]);
  }, [stop, setMessages]);

  const visibleMessages = useMemo(() => {
    const settled = status !== 'submitted' && status !== 'streaming';
    return dedupeAssistantMessages(ensureFinalToolConfirmation(messages, settled));
  }, [messages, status]);
  const friendlyError = useMemo(() => {
    if (!error) return null;
    return { ...error, message: formatCommanderError(error) };
  }, [error]);

  const reloadCommander = useCallback(() => {
    retryingRef.current = false;
    retryCountRef.current = 0;
    autoToolTurnRef.current = true;
    toolTurnRef.current = { count: 0, names: new Set() };
    return regenerate();
  }, [regenerate]);

  return {
    commanderMessages: visibleMessages,
    commanderInput: input,
    updateCommanderInput: setInput,
    sendCommanderCommand: sendCommand,
    deployQuery,
    isCommanderWaiting: status === 'submitted',
    isCommanderLoading: status === 'submitted' || status === 'streaming',
    commanderError: friendlyError,
    reloadCommander,
    stopCommander: stopCommand,
  };
}

/**
 * The MCP tools that Brain sees. The tool set is fixed: grants change which targets
 * `list_targets` returns, never which tools exist. There are no tools for Docker, networks
 * or the host. `request_more_time` only asks the operator for an extension, except on an
 * automatic grant.
 *
 * Autogrant: when the operator turned on the global `brain-autogrant` setting, `list_targets`
 * also lists every running container that DevHarbour can grant, and `acquire_access` opens a
 * grant to one of them or to the DevHarbour browser. `release_access` ends a grant. Brain
 * cannot change the setting.
 *
 * `open_shell` starts a persistent shell; `execute` with its `shell_id` types a command into
 * it. Without `shell_id`, `execute` starts one process per call, as before.
 *
 * A browser target is a signed-in DevHarbour browser without a shell. The display tools work on
 * its page, and `navigate_browser` opens dashboard paths when the grant allows input.
 */
import { randomUUID } from 'node:crypto';
import { BRIMI_TOOLS, BrimiError, runBrimi } from './brimi.js';
import { uploadScope } from './uploads.js';
import { MAX_UPLOAD_BYTES, UploadError } from '../containerUpload.js';
import {
	BRAIN_GRANT_MINUTES,
	type BrainGrantMinutes,
	type BrainWorkContext
} from '../../brainTypes.js';
import { browserLocation, captureBrowser, navigateBrowser, openBrowserFrames } from './browser.js';
import {
	actInBrowser,
	formatPageRead,
	parsePageActions,
	readBrowserPage,
	SETTLE_DEFAULT_MS,
	SETTLE_MAX_MS
} from './browserPage.js';
import { publicRecordingOrigin, RECORDING_LIMITS, recordingScope } from './recordings.js';
import type { BrainExecution, BrainGrant } from './state.js';
import { GOAL_LIMIT, brainDocker, brainState, recordAudit } from './state.js';
import {
	acquireAccess,
	AUTOGRANT_BROWSER,
	autograntCandidates,
	extendAutomaticGrant
} from './autogrant.js';
import { autograntEnabled } from './autograntConfig.js';
import {
	publicScreenshotScope,
	screenshotDashboardOrigin,
	screenshotFileScope,
	screenshotGrantIsCurrent,
	screenshotViews
} from './screenshotFiles.js';
import { captureDisplay, ScreenshotError, type CapturedDisplay } from '../vncScreenshot.js';
import {
	DisplayInputError,
	INPUT_LIMITS,
	KEY_NAMES,
	parseActions,
	parseCrop,
	summarizeActions
} from '../displayInput.js';
import { isScreenshotQuality, SCREENSHOT_QUALITIES } from '../../screenshotQuality.js';
import {
	BrainAccessError,
	grantView,
	liveGrant,
	pruneExpiredGrants,
	requestTime,
	revokeGrant
} from './access.js';
import {
	BrainExecutionError,
	EXECUTION_LIMITS,
	readOutput,
	startExecution,
	stopExecutionForBrain,
	waitForOutput,
	waitUntilSettled,
	writeInput
} from './executions.js';
import {
	commandOutput,
	openShell,
	readShellOutput,
	runInShell,
	shellOf,
	shellsOf,
	shellView,
	waitForCommand,
	waitForPrompt
} from './shells.js';

export interface ToolDefinition {
	name: string;
	title: string;
	description: string;
	inputSchema: Record<string, unknown>;
	annotations?: Record<string, boolean>;
}

export interface ToolResult {
	content: (
		| { type: 'text'; text: string }
		| { type: 'image'; data: string; mimeType: 'image/jpeg' }
	)[];
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
}

const MAX_WAIT_SECONDS = EXECUTION_LIMITS.waitMs / 1000;
const id = { type: 'string', minLength: 1, maxLength: 64 };
const waitSeconds = (fallback: number) => ({
	type: 'integer',
	minimum: 0,
	maximum: MAX_WAIT_SECONDS,
	default: fallback,
	description: `Seconds to wait for output or completion (0 to ${MAX_WAIT_SECONDS})`
});

const DEFAULT_SETTLE_MS = 500;
const pixel = { type: 'integer', minimum: 0, maximum: INPUT_LIMITS.coordinate };
/** Options that both display tools share: delivery, quality and an optional region. */
const DISPLAY_PROPERTIES = {
	brighten: { type: 'boolean' },
	delivery: {
		type: 'string',
		enum: ['link', 'inline', 'file', 'public'],
		description:
			'Use link for a signed-in dashboard view, file for an authenticated connector download, or public for a one-time link when the operator enables it.'
	},
	quality: {
		type: 'string',
		enum: SCREENSHOT_QUALITIES,
		description:
			'Defaults to native for dashboard and one-time links, and compact otherwise. Large images may exceed the inline size limit.'
	},
	crop: {
		type: 'object',
		description:
			'Capture only this region, in full display pixels. Quality limits apply to the region.',
		properties: { x: pixel, y: pixel, width: pixel, height: pixel },
		required: ['x', 'y', 'width', 'height'],
		additionalProperties: false
	}
};
const DISPLAY_ARGUMENTS = ['target_id', 'brighten', 'quality', 'delivery', 'crop'];

const TOOL_DEFINITIONS: ToolDefinition[] = [
	...BRIMI_TOOLS,
	{
		name: 'prepare_file_upload',
		title: 'Prepare a container file upload',
		description:
			'Get a one-use HTTPS upload URL for one file in a live container grant. Manual and automatic grants work the same. PUT raw file bytes with application/octet-stream. The response returns the inbox path. No file is executed or unpacked.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			properties: {
				target_id: id,
				filename: { type: 'string', minLength: 1, maxLength: 200 },
				size_bytes: { type: 'integer', minimum: 0, maximum: MAX_UPLOAD_BYTES }
			},
			required: ['target_id', 'filename', 'size_bytes']
		}
	},
	{
		name: 'list_targets',
		title: 'List granted containers',
		description:
			'List the containers that the operator granted to you. Only these targets accept commands. Grants expire, and they end when a container stops, restarts or is rebuilt; call this tool again when a target_id is rejected. Choose the target that matches the task. If more than one target could match, ask the user which one to use. When the operator turned on Autogrant, autogrant is true and available lists the running containers, and the DevHarbour browser, that you can open with acquire_access when the task needs them.',
		inputSchema: { type: 'object', properties: {}, additionalProperties: false },
		annotations: { readOnlyHint: true, openWorldHint: false }
	},
	{
		name: 'capture_screenshot',
		title: 'Capture a granted container display',
		description:
			'Capture the granted display, or the page of a granted DevHarbour browser, and return a private dashboard link when configured. Requires a target_id from list_targets with screenshot_allowed true. No input goes to the display. Use crop to read one region of the display in full detail. The result reports the display size and the captured region, so image pixels map to display pixels.',
		inputSchema: {
			type: 'object',
			properties: { target_id: id, ...DISPLAY_PROPERTIES },
			required: ['target_id'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: true, openWorldHint: false }
	},
	{
		name: 'interact_display',
		title: 'Click and type on a granted display',
		description:
			'Send pointer and key actions to the granted display or DevHarbour browser page, wait for it to settle, then capture it like capture_screenshot. Requires a target_id from list_targets with input_allowed true. Coordinates are full display pixels: convert from a scaled or cropped image with the reported display size and region. Actions run in order in one shared VNC session or in the browser page; every button and modifier is released at the end. Input can change or start operations in the applications on the display. Do not send input that the user did not ask for.',
		inputSchema: {
			type: 'object',
			properties: {
				target_id: id,
				actions: {
					type: 'array',
					minItems: 1,
					maxItems: INPUT_LIMITS.actions,
					description: `Up to ${INPUT_LIMITS.actions} actions. hold must be last: it presses the selected button without moving, captures while held, then releases. type sends at most ${INPUT_LIMITS.textLength} characters; newline is Return and tab is Tab. key accepts one character or ${KEY_NAMES.join(', ')}. wait actions total at most ${INPUT_LIMITS.totalWaitMs} ms.`,
					items: {
						type: 'object',
						properties: {
							type: {
								type: 'string',
								enum: ['move', 'click', 'hold', 'drag', 'scroll', 'type', 'key', 'wait']
							},
							x: pixel,
							y: pixel,
							to_x: { ...pixel, description: 'drag end' },
							to_y: { ...pixel, description: 'drag end' },
							button: { type: 'string', enum: ['left', 'middle', 'right'], default: 'left' },
							count: { type: 'integer', enum: [1, 2], default: 1 },
							direction: { type: 'string', enum: ['up', 'down', 'left', 'right'], default: 'down' },
							amount: {
								type: 'integer',
								minimum: 1,
								maximum: INPUT_LIMITS.scrollAmount,
								default: 1
							},
							text: { type: 'string', minLength: 1, maxLength: INPUT_LIMITS.textLength },
							key: { type: 'string', minLength: 1 },
							modifiers: {
								type: 'array',
								items: { type: 'string', enum: ['ctrl', 'shift', 'alt', 'super'] }
							},
							ms: { type: 'integer', minimum: 0, maximum: INPUT_LIMITS.waitMs }
						},
						required: ['type'],
						additionalProperties: false
					}
				},
				capture_while_dragging: {
					type: 'boolean',
					description:
						'Capture at the endpoint of the final drag before releasing the selected mouse button. Requires the last action to be a drag.'
				},
				settle_ms: {
					type: 'integer',
					minimum: 0,
					maximum: INPUT_LIMITS.settleMs,
					default: DEFAULT_SETTLE_MS,
					description:
						'Wait before capture. For hold or capture_while_dragging, the button stays down during this wait.'
				},
				...DISPLAY_PROPERTIES
			},
			required: ['target_id', 'actions'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }
	},
	{
		name: 'start_display_recording',
		title: 'Start recording a granted display',
		description:
			'Start a bounded background video recording without sending input. Use a target with screenshot permission. Returns a recording ID. Recording can span other calls and stops at the time limit or when you call stop_display_recording.',
		inputSchema: {
			type: 'object',
			properties: {
				target_id: id,
				max_seconds: {
					type: 'integer',
					minimum: 1,
					maximum: RECORDING_LIMITS.seconds,
					default: RECORDING_LIMITS.defaultSeconds
				},
				fps: {
					type: 'integer',
					minimum: 1,
					maximum: RECORDING_LIMITS.fps,
					default: RECORDING_LIMITS.defaultFps
				},
				crop: DISPLAY_PROPERTIES.crop
			},
			required: ['target_id'],
			additionalProperties: false
		},
		annotations: { destructiveHint: false, openWorldHint: false }
	},
	{
		name: 'navigate_browser',
		title: 'Open a DevHarbour page in a granted browser',
		description:
			'Open a dashboard path, such as / or /apps/devharbour/settings, in a granted DevHarbour browser and wait for the page to load. Requires a browser target from list_targets with input_allowed true. The browser is signed in as the operator: pages can start operations, so open only what the user asked for. Returns the location and title; capture the page with capture_screenshot.',
		inputSchema: {
			type: 'object',
			properties: {
				target_id: id,
				path: {
					type: 'string',
					minLength: 1,
					maxLength: 2048,
					description: 'Dashboard path that starts with one /'
				}
			},
			required: ['target_id', 'path'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }
	},
	{
		name: 'read_browser_page',
		title: 'Read the controls of a granted browser page',
		description:
			'List the visible buttons, links, fields, tabs and headings of a granted DevHarbour browser page, including app frames, as text with refs such as e4 and their viewport positions. Requires a browser target from list_targets with screenshot_allowed true. Read before act_in_browser; refs expire at the next read. Use capture_screenshot only for visual questions that this list cannot answer.',
		inputSchema: {
			type: 'object',
			properties: { target_id: id },
			required: ['target_id'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
	},
	{
		name: 'act_in_browser',
		title: 'Act on controls of a granted browser page',
		description:
			'Click, point at, fill, select, press keys or scroll on refs from the latest read_browser_page. A drawn pointer glides to each element before it acts, so the live view and display recordings show every step, and each action enters the timed action log of a recording. Requires input_allowed true. The browser is signed in as the operator: act only as the user asked. Returns what was done and a fresh page read with new refs.',
		inputSchema: {
			type: 'object',
			properties: {
				target_id: id,
				actions: {
					type: 'array',
					minItems: 1,
					maxItems: 10,
					description:
						'Up to 10 actions in order. fill replaces the field text and types it visibly; press takes one character or a key name such as enter, escape, tab, page_down; wait actions total at most 5000 ms.',
					items: {
						type: 'object',
						properties: {
							type: {
								type: 'string',
								enum: ['click', 'hover', 'fill', 'select', 'press', 'scroll', 'wait']
							},
							ref: { type: 'string', pattern: '^e[1-9][0-9]{0,3}$' },
							button: { type: 'string', enum: ['left', 'middle', 'right'], default: 'left' },
							count: { type: 'integer', enum: [1, 2], default: 1 },
							text: { type: 'string', maxLength: 500 },
							value: {
								type: 'string',
								maxLength: 200,
								description: 'select option value or label'
							},
							key: { type: 'string', minLength: 1, maxLength: 20 },
							modifiers: {
								type: 'array',
								items: { type: 'string', enum: ['ctrl', 'shift', 'alt', 'super'] }
							},
							direction: {
								type: 'string',
								enum: ['up', 'down', 'left', 'right'],
								default: 'down'
							},
							amount: { type: 'integer', minimum: 1, maximum: 20, default: 3 },
							ms: { type: 'integer', minimum: 0, maximum: 2000 }
						},
						required: ['type'],
						additionalProperties: false
					}
				},
				settle_ms: { type: 'integer', minimum: 0, maximum: 3000, default: 600 }
			},
			required: ['target_id', 'actions'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }
	},
	...([false, true] as const).map((stop) => ({
		name: stop ? 'stop_display_recording' : 'get_display_recording',
		title: stop ? 'Stop a display recording' : 'Check a display recording',
		description: stop
			? 'Stop capturing and begin finalizing the MP4. Poll get_display_recording until ready or failed.'
			: 'Check a recording. When ready, download its silent MP4 through the authenticated path, or request public delivery to attach it in chat when the operator enables one-time recording links.',
		inputSchema: {
			type: 'object',
			properties: {
				recording_id: id,
				...(!stop && { delivery: { type: 'string', enum: ['file', 'public'], default: 'file' } })
			},
			required: ['recording_id'],
			additionalProperties: false
		},
		annotations: {
			readOnlyHint: !stop,
			idempotentHint: true,
			destructiveHint: false,
			openWorldHint: false
		}
	})),
	{
		name: 'open_shell',
		title: 'Open a persistent shell',
		description:
			"Start a persistent interactive shell in one granted container, in a terminal that the operator watches. It prefers zsh, then bash, then sh, and loads the user's shell startup files. Prefer a shell for multi-step work: pass its shell_id to execute, and the working directory, variables and history carry over between commands. Output can contain the user's prompt. Open a second shell, with a name such as build, only for work that must run in parallel. Open shells count toward the running-command limit of the target; close a shell with cancel_execution. Waits for the first prompt and returns shell_id and ready.",
		inputSchema: {
			type: 'object',
			properties: {
				target_id: { ...id, description: 'target_id from list_targets' },
				name: {
					type: 'string',
					pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$',
					description: 'Short shell name, unique in the target. Default: main, then shell-2.'
				},
				workdir: {
					type: 'string',
					description: 'Absolute start directory. Defaults to the target workdir.'
				},
				wait_seconds: waitSeconds(15)
			},
			required: ['target_id'],
			additionalProperties: false
		},
		annotations: { destructiveHint: false, openWorldHint: true }
	},
	{
		name: 'execute',
		title: 'Run a command',
		description:
			"Run a shell command in one granted container as the granted user. The operator follows your work in the dashboard: give every command a goal, one short sentence that says what the command should accomplish. With shell_id from open_shell, the command is typed into that persistent shell: the working directory and variables carry over, the result has command_id, exit_code and cwd, and status is the command's status. A shell runs one command at a time; a busy shell refuses another command. Without shell_id, every call starts a new process with bash -lc (or sh -lc when bash is missing), and nothing carries over; stdin is /dev/null unless interactive is true. The operator can take control of the terminal at any time; execute in that shell, write_stdin and cancel_execution are then refused until the operator hands control back. When the status is still running, call read_output with execution_id and next_cursor.",
		inputSchema: {
			type: 'object',
			properties: {
				target_id: { ...id, description: 'target_id from list_targets' },
				command: { type: 'string', minLength: 1, maxLength: EXECUTION_LIMITS.command },
				goal: {
					type: 'string',
					minLength: 1,
					maxLength: GOAL_LIMIT,
					description:
						'One short sentence for the operator: what this command should accomplish, not how. Example: "Confirm the branch is clean before the refactor."'
				},
				intent: {
					type: 'string',
					maxLength: GOAL_LIMIT,
					description:
						'Optional broader task for this container, displayed as Working on. Supply when the task changes; an empty string clears it.'
				},
				shell_id: {
					...id,
					description: 'shell_id from open_shell. Not combined with workdir or interactive.'
				},
				workdir: {
					type: 'string',
					description: 'Absolute working directory. Defaults to the target workdir.'
				},
				interactive: {
					type: 'boolean',
					default: false,
					description: 'Connect stdin to the terminal for write_stdin'
				},
				wait_seconds: waitSeconds(20)
			},
			required: ['target_id', 'command', 'goal'],
			additionalProperties: false
		},
		annotations: { destructiveHint: true, openWorldHint: true }
	},
	{
		name: 'read_output',
		title: 'Read command output',
		description:
			"Read output of an execution or shell from a cursor. Use next_cursor from the previous result. With wait_seconds, wait for new output or completion first. For a shell, output is plain text without colours, status is the shell's status, and command reports the current or last command with its status, exit_code and cwd; output stops at the end of that command until the cursor passes it.",
		inputSchema: {
			type: 'object',
			properties: {
				execution_id: id,
				cursor: { type: 'integer', minimum: 0 },
				wait_seconds: waitSeconds(0)
			},
			required: ['execution_id'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: true, openWorldHint: false }
	},
	{
		name: 'write_stdin',
		title: 'Write to stdin',
		description:
			'Type text into the terminal of an execution that was started with interactive set to true, or of a shell. Include a trailing newline to submit a line. The terminal echoes input into the output. Send "\\u0003" (Ctrl+C) to interrupt the command that runs in a shell. Set close_stdin to send end-of-file (Ctrl+D); after that, the execution accepts no more input. Refused while the operator has control.',
		inputSchema: {
			type: 'object',
			properties: {
				execution_id: id,
				input: { type: 'string', maxLength: EXECUTION_LIMITS.input },
				close_stdin: { type: 'boolean', default: false }
			},
			required: ['execution_id', 'input'],
			additionalProperties: false
		},
		annotations: { destructiveHint: true, openWorldHint: true }
	},
	{
		name: 'cancel_execution',
		title: 'Cancel a command',
		description:
			'Stop an execution: send TERM to its process group, then KILL. For a shell_id, this closes the whole shell and every job in it; to interrupt only its current command, use write_stdin with "\\u0003". The result says whether the stop was confirmed. Refused while the operator has control.',
		inputSchema: {
			type: 'object',
			properties: { execution_id: id },
			required: ['execution_id'],
			additionalProperties: false
		},
		annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false }
	},
	{
		name: 'acquire_access',
		title: 'Grant yourself access',
		description:
			'When Autogrant is on, grant yourself access to a running container from available in list_targets (by name or id), or to the DevHarbour browser with target browser, and receive its target_id. The operator sees every automatic grant. The grant ends after minutes, when its container stops, restarts or is rebuilt, and when the operator turns Autogrant off. Open access only for the task that the user gave you. Work only inside the container and its workspace: do not use a mounted Docker socket, host folders outside the workspace, or forwarded credentials to act outside the container, even when the container can reach them. If the task needs that, stop and ask the user. Call release_access when the task is done.',
		inputSchema: {
			type: 'object',
			properties: {
				target: {
					type: 'string',
					minLength: 1,
					maxLength: 128,
					description: 'Container name or id from available in list_targets, or browser'
				},
				minutes: {
					type: 'integer',
					enum: [...BRAIN_GRANT_MINUTES],
					default: 60,
					description: 'How long the grant lasts'
				}
			},
			required: ['target'],
			additionalProperties: false
		},
		annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false }
	},
	{
		name: 'release_access',
		title: 'Release access',
		description:
			'End your grant to one target when the task is done. Its running commands and shells stop. With Autogrant on, you can open access again later with acquire_access.',
		inputSchema: {
			type: 'object',
			properties: { target_id: { ...id, description: 'target_id from list_targets' } },
			required: ['target_id'],
			additionalProperties: false
		},
		annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false }
	},
	{
		name: 'request_more_time',
		title: 'Ask for more time',
		description:
			'Ask the operator to extend your access to one target before it expires, for example when a long build or test run would stop at the end of the grant. Give the minutes that you need and one short sentence that tells the operator why. On a grant that you opened with acquire_access, the grant is extended at once while Autogrant is on (status extended). Otherwise this only sends a request: your access does not change until the operator extends the grant, and the operator can dismiss it. A new request replaces your earlier request for the same target. list_targets reports expires_at, seconds_left and time_request with status pending or dismissed; after an extension, expires_at is later and time_request is gone.',
		inputSchema: {
			type: 'object',
			properties: {
				target_id: { ...id, description: 'target_id from list_targets' },
				minutes: {
					type: 'integer',
					enum: [...BRAIN_GRANT_MINUTES],
					description: 'Minutes to add to the current end of the grant'
				},
				reason: {
					type: 'string',
					minLength: 1,
					maxLength: GOAL_LIMIT,
					description:
						'One short sentence for the operator: why you need more time. Example: "The full browser suite needs about 30 more minutes."'
				}
			},
			required: ['target_id', 'minutes', 'reason'],
			additionalProperties: false
		},
		annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false }
	}
];

const workSessions = new Map<string, BrainWorkContext>();
const WORK_LIMIT = 200;
const operatorGoal = {
	type: 'string',
	minLength: 1,
	maxLength: GOAL_LIMIT,
	description: 'One short sentence explaining the purpose to the operator. Never include secrets.'
};
const onlyReads = (tool: ToolDefinition) => tool.annotations?.readOnlyHint === true;

export const BRAIN_TOOLS: ToolDefinition[] = [
	{
		name: 'set_session',
		title: 'Report your work session',
		description:
			'Report your agent, optional chat name, and overall goal. Pass the returned work_id to later calls. Resend work_id to update that same work session. This does not grant access.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			properties: {
				work_id: id,
				agent: { ...id, maxLength: 80 },
				session_name: { ...id, maxLength: 120 },
				goal: operatorGoal
			},
			required: ['agent', 'goal']
		}
	},
	...TOOL_DEFINITIONS.map((tool) => {
		const required = (tool.inputSchema.required as string[] | undefined) ?? [];
		return {
			...tool,
			inputSchema: {
				...tool.inputSchema,
				properties: {
					...(tool.inputSchema.properties as Arguments),
					goal: operatorGoal,
					work_id: {
						...id,
						description: 'Work identifier returned by set_session. This is not a grant.'
					}
				},
				required: onlyReads(tool) ? required : [...new Set([...required, 'goal', 'work_id'])]
			}
		};
	})
];

/** Read the optional explicit context. Missing context never inherits another chat. */
function workOf(id: string | undefined): BrainWorkContext | undefined {
	if (id === undefined) return undefined;
	const work = workSessions.get(id);
	if (!work) throw new ToolInputError('Unknown work_id. Call set_session first.');
	return work;
}

/** Register or update a bounded, process-local work session. */
export function registerBrainWork(args: Arguments): BrainWorkContext {
	const workId = text(args, 'work_id', false, 64);
	const previous = workSessions.get(workId ?? '');
	if (workId !== undefined && !previous)
		throw new ToolInputError('Unknown work_id. Start a new work session.');
	const agent = text(args, 'agent', true, 80).trim();
	if (!agent) throw new ToolInputError('agent must not be blank.');
	const sessionName = text(args, 'session_name', false, 120)?.trim();
	const work = { id: previous?.id ?? randomUUID(), agent, sessionName, goal: goalOf(args) };
	workSessions.delete(work.id);
	workSessions.set(work.id, work);
	if (workSessions.size > WORK_LIMIT) {
		const oldest = workSessions.keys().next().value;
		if (oldest) workSessions.delete(oldest);
	}
	return work;
}

/** Record only typed summaries; never copy tool payloads, URLs or output into activity. */
function activityResult(result: ToolResult): string | undefined {
	const data = result.structuredContent;
	if (!data) return undefined;
	if (typeof data.exit_code === 'number') return `Exit ${data.exit_code}`;
	if (Array.isArray(data.targets)) return `${data.targets.length} targets`;
	if (data.ready === true) return 'Ready';
	const states = [
		'running',
		'stopping',
		'stopped',
		'recording',
		'finalizing',
		'ready',
		'pending',
		'failed'
	];
	return typeof data.status === 'string' && states.includes(data.status) ? data.status : undefined;
}

/** Invalid tool input; reported to Brain as a tool error, not a protocol error. */
class ToolInputError extends Error {}

type Arguments = Record<string, unknown>;

/** Accept only a plain object with known keys. */
function argumentsOf(value: unknown, allowed: string[]): Arguments {
	if (value === undefined || value === null) return {};
	if (typeof value !== 'object' || Array.isArray(value))
		throw new ToolInputError('Arguments must be an object');
	const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
	if (unknown.length) throw new ToolInputError(`Unknown arguments: ${unknown.join(', ')}`);
	return value as Arguments;
}

function text(args: Arguments, key: string, required: true, max?: number): string;
function text(args: Arguments, key: string, required: false, max?: number): string | undefined;
/** Read a string argument. */
function text(args: Arguments, key: string, required: boolean, max = 4096): string | undefined {
	const value = args[key];
	if (value === undefined && !required) return undefined;
	if (typeof value !== 'string' || value.length > max)
		throw new ToolInputError(`${key} must be a string of at most ${max} characters`);
	return value;
}

/** Read an optional non-negative integer argument. */
function integer(args: Arguments, key: string, maximum: number): number | undefined {
	const value = args[key];
	if (value === undefined) return undefined;
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > maximum)
		throw new ToolInputError(`${key} must be an integer from 0 to ${maximum}`);
	return value;
}

/** Read an optional boolean argument. */
function flag(args: Arguments, key: string): boolean | undefined {
	const value = args[key];
	if (value === undefined) return undefined;
	if (typeof value !== 'boolean') throw new ToolInputError(`${key} must be true or false`);
	return value;
}

/** Find an execution whose grant still applies. */
async function ownedExecution(executionId: string): Promise<BrainExecution> {
	const execution = brainState.executions.get(executionId);
	if (!execution) throw new BrainExecutionError('Unknown execution_id', 404);
	await liveGrant(execution.grantId);
	return execution;
}

/** Current or last command of a shell, in the tool result shape. */
function commandResult(execution: BrainExecution) {
	const current = execution.shell?.current;
	if (!current) return {};
	return {
		command: {
			command_id: current.id,
			status: current.status,
			...(current.exitCode === undefined ? {} : { exit_code: current.exitCode }),
			...(current.cwd === undefined ? {} : { cwd: current.cwd })
		}
	};
}

/** Output page in the tool result shape. */
function outputResult(execution: BrainExecution, cursor?: number) {
	if (execution.kind === 'shell') {
		const page = readShellOutput(execution, cursor);
		return {
			execution_id: execution.id,
			shell_id: execution.id,
			target_id: execution.grantId,
			status: execution.status,
			controller: execution.controller,
			...(execution.exitCode === undefined ? {} : { exit_code: execution.exitCode }),
			...(execution.error ? { error: execution.error } : {}),
			ready: execution.shell?.ready ?? false,
			...(execution.shell?.cwd === undefined ? {} : { cwd: execution.shell.cwd }),
			...commandResult(execution),
			output: page.text,
			cursor: page.cursor,
			next_cursor: page.nextCursor,
			truncated_before: page.truncatedBefore,
			more_output: page.more,
			...grantExpiry(execution.grantId)
		};
	}
	const view = readOutput(execution, cursor);
	return {
		execution_id: execution.id,
		target_id: execution.grantId,
		status: view.status,
		// `operator`: the operator is typing; Brain input and cancel are refused.
		controller: execution.controller,
		...(view.exitCode === undefined ? {} : { exit_code: view.exitCode }),
		...(execution.error ? { error: execution.error } : {}),
		output: view.text,
		cursor: view.cursor,
		next_cursor: view.nextCursor,
		truncated_before: view.truncatedBefore,
		more_output: view.more,
		...grantExpiry(execution.grantId)
	};
}

/**
 * Link a call to a known execution, and for a shell to the command that runs or ran last,
 * which is the command that the call reads from, types into or interrupts.
 */
function linkExecution(links: AuditLinks, executionId: string): void {
	const execution = brainState.executions.get(executionId);
	if (!execution) return;
	links.executionId = execution.id;
	const current = execution.shell?.current;
	if (current) links.commandId = current.id;
}

/** Seconds until a grant ends, never negative. */
function secondsLeft(grant: BrainGrant, now = Date.now()): number {
	return Math.max(0, Math.floor((grant.expiresAt - now) / 1000));
}

/** Brain's time request in the tool result shape. */
function timeRequestResult(grant: BrainGrant) {
	const request = grant.timeRequest;
	if (!request) return {};
	return {
		time_request: {
			status: request.status,
			minutes: request.minutes,
			requested_at: new Date(request.at).toISOString()
		}
	};
}

/** End of the grant that an execution uses, so Brain notices an extension or a near end. */
function grantExpiry(grantId: string) {
	const grant = brainState.grants.get(grantId);
	if (!grant) return {};
	return {
		grant_expires_at: new Date(grant.expiresAt).toISOString(),
		grant_seconds_left: secondsLeft(grant)
	};
}

/** Wrap structured data in an MCP tool result. */
function success(data: Record<string, unknown>): ToolResult {
	return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
}

/** Explain a refusal or failure to Brain without internal details. */
function failure(message: string): ToolResult {
	return { content: [{ type: 'text', text: message }], isError: true };
}

/** Run one tool. Every call, including refusals, is recorded in the audit log. */
export async function callTool(name: string, input: unknown): Promise<ToolResult> {
	let target: string | undefined;
	let detail = '';
	const links: AuditLinks = {};
	const callId = randomUUID();
	let work: BrainWorkContext | undefined;
	let policyFailure: string | undefined;
	try {
		if (name === 'set_session') {
			work = registerBrainWork(argumentsOf(input, ['work_id', 'agent', 'session_name', 'goal']));
			recordAudit({ callId, tool: name, work, goal: work.goal, detail: '', outcome: 'ok' });
			return success({ work_id: work.id });
		}
		const tool = TOOL_DEFINITIONS.find((candidate) => candidate.name === name);
		if (!tool) throw new ToolInputError('Unknown tool.');
		const keys = Object.keys((tool.inputSchema.properties as Arguments) ?? {});
		const { work_id, goal, ...args } = argumentsOf(input, [...keys, 'work_id', 'goal']);
		policyFailure = 'Invalid work session';
		work = workOf(text({ work_id }, 'work_id', false, 64));
		policyFailure = 'Missing or invalid call goal';
		if (goal !== undefined || !onlyReads(tool)) links.goal = goalOf({ goal });
		policyFailure = 'Overall goal not set';
		if (!onlyReads(tool) && !work)
			throw new ToolInputError('Set an overall goal with set_session and pass work_id.');
		policyFailure = undefined;
		if (name === 'execute') args.goal = links.goal;
		const result = name.startsWith('brimi_')
			? await brimiTool(name, args, work)
			: await runTool(
					name,
					args,
					(value, description) => {
						target = value;
						detail = description;
					},
					links
				);
		recordAudit({
			callId,
			work,
			tool: name,
			target,
			detail,
			result: activityResult(result),
			outcome: 'ok',
			...links
		});
		return result;
	} catch (cause) {
		const known =
			cause instanceof ToolInputError ||
			cause instanceof BrimiError ||
			cause instanceof UploadError ||
			cause instanceof BrainAccessError ||
			cause instanceof ScreenshotError ||
			cause instanceof DisplayInputError ||
			cause instanceof BrainExecutionError;
		const message = known ? (cause as Error).message : 'The tool failed unexpectedly';
		const denied =
			(cause instanceof BrainAccessError && [403, 404, 410].includes(cause.status)) ||
			(cause instanceof BrainExecutionError && cause.status === 404);
		recordAudit({
			callId,
			work,
			result: policyFailure,
			tool: name,
			target,
			detail: detail || message,
			outcome: denied ? 'denied' : 'error',
			...links
		});
		if (!known) console.error('[brain] tool failed', cause);
		return failure(message);
	}
}

/** Check the work binding for reads as well as mutations. Never audit transcript text. */
async function brimiTool(name: string, args: Arguments, work: BrainWorkContext | undefined) {
	if (!work) throw new ToolInputError('Pass the work_id that created the Brimi chat.');
	return success(await runBrimi(name, args, work.id));
}

/**
 * What one call used, so the dashboard shows the call with its command instead of in a
 * separate activity list. Set as soon as known; a refused call keeps what was set.
 */
interface AuditLinks {
	executionId?: string;
	commandId?: string;
	goal?: string;
	grantId?: string;
}

/** Read the required goal of an `execute` call. */
function goalOf(args: Arguments): string {
	const goal = text(args, 'goal', false, GOAL_LIMIT)?.trim();
	if (!goal)
		throw new ToolInputError(
			'goal is required: one short sentence that tells the operator what the call should accomplish'
		);
	return goal;
}

type Delivery = 'link' | 'inline' | 'file' | 'public';

/** Image geometry for Brain: display size, captured region and encoded image size. */
function geometry(captured: CapturedDisplay) {
	return {
		display: captured.display,
		region: captured.region,
		image_size: captured.imageSize
	};
}

/** One line that tells Brain how image pixels map to display pixels. */
function geometryText({ display, region, imageSize }: CapturedDisplay): string {
	return `Display ${display.width} x ${display.height}; image shows region x ${region.x}, y ${region.y}, ${region.width} x ${region.height} at ${imageSize.width} x ${imageSize.height}.`;
}

/**
 * Capture, or send input and then capture, on a granted display. Screenshot permission is
 * required for both; input also requires the separate input permission. The grant is checked
 * again after the VNC handshake, before any input, and again before the image is returned.
 */
async function displayTool(
	interact: boolean,
	input: unknown,
	describe: (target: string | undefined, detail: string) => void,
	links: AuditLinks
): Promise<ToolResult> {
	const args = argumentsOf(
		input,
		interact
			? [...DISPLAY_ARGUMENTS, 'actions', 'settle_ms', 'capture_while_dragging']
			: DISPLAY_ARGUMENTS
	);
	const origin = screenshotDashboardOrigin();
	const publicShare = publicScreenshotScope.getStore();
	const files = screenshotFileScope.getStore();
	const delivery = args.delivery ?? (publicShare ? 'public' : origin ? 'link' : 'inline');
	if (delivery !== 'link' && delivery !== 'inline' && delivery !== 'file' && delivery !== 'public')
		throw new ToolInputError('delivery must be link, inline, file, or public');
	const quality =
		args.quality ?? (delivery === 'link' || delivery === 'public' ? 'native' : 'compact');
	if (!isScreenshotQuality(quality))
		throw new ToolInputError('quality must be compact, balanced, or native');
	const targetId = text(args, 'target_id', true, 64);
	const boost = flag(args, 'brighten');
	const crop = parseCrop(args.crop);
	const actions = interact ? parseActions(args.actions) : undefined;
	const captureWhileDragging = flag(args, 'capture_while_dragging');
	if (captureWhileDragging && actions?.at(-1)?.type !== 'drag')
		throw new ToolInputError('capture_while_dragging requires a final drag action');
	const settleMs = integer(args, 'settle_ms', INPUT_LIMITS.settleMs) ?? DEFAULT_SETTLE_MS;
	const grant = await liveGrant(targetId);
	links.grantId = grant.id;
	describe(
		grant.containerName,
		actions
			? `Display input: ${summarizeActions(actions)}`
			: grant.kind === 'browser'
				? 'Capture browser page'
				: 'Capture container display'
	);
	if (!grant.allowScreenshot)
		throw new BrainAccessError('The operator did not allow screenshots for this grant.', 403);
	if (actions && !grant.allowInput)
		throw new BrainAccessError('The operator did not allow display input for this grant.', 403);
	const browser = grant.kind === 'browser';
	const info = browser ? undefined : await brainDocker().getContainer(grant.containerId).inspect();
	if (info && (info.Id !== grant.containerId || info.State.StartedAt !== grant.startedAt))
		throw new BrainAccessError('The container run changed. Ask the operator for a new grant.', 410);
	if (delivery === 'public' && !publicShare)
		throw new ScreenshotError(
			'The operator has not enabled public screenshot links on this listener.',
			502
		);
	if (delivery === 'file' && !files)
		throw new ScreenshotError('File delivery requires the authenticated MCP listener.', 502);
	if (delivery === 'link' && !origin)
		throw new ScreenshotError('Set the DevHarbour dashboard ORIGIN to create browser links.', 502);
	const options = {
		boost,
		quality,
		crop,
		input: actions && {
			actions,
			settleMs,
			captureWhileDragging,
			authorize: async () => {
				const current = await liveGrant(targetId);
				if (current !== grant || !current.allowInput || !screenshotGrantIsCurrent(current))
					throw new BrainAccessError('Display input access ended.', 410);
			}
		}
	};
	const captured = info
		? await captureDisplay(info, options)
		: await captureBrowser(grant.id, options);
	if ((await liveGrant(targetId)) !== grant || !screenshotGrantIsCurrent(grant))
		throw new BrainAccessError('Screenshot access ended.', 410);
	return deliverCapture(grant, captured, delivery, { origin, publicShare, files });
}

/** Return a capture in the requested delivery mode, with its geometry. */
function deliverCapture(
	grant: BrainGrant,
	captured: CapturedDisplay,
	delivery: Delivery,
	sinks: {
		origin?: string;
		publicShare?: ReturnType<typeof publicScreenshotScope.getStore>;
		files?: ReturnType<typeof screenshotFileScope.getStore>;
	}
): ToolResult {
	const { image } = captured;
	const shape = geometry(captured);
	const where = geometryText(captured);
	if (delivery === 'public' && sinks.publicShare) {
		const file = sinks.publicShare.files.issue(grant, image);
		const url = new URL(file.path, sinks.publicShare.origin).href;
		return {
			content: [
				{
					type: 'text',
					text: `One-time screenshot download: ${url} (expires ${file.expiresAt}). ${where}`
				}
			],
			structuredContent: { ...file, url, ...shape }
		};
	}
	if (delivery === 'link' && sinks.origin) {
		const view = screenshotViews.issue(grant, image);
		const url = new URL(view.path, sinks.origin).href;
		return {
			content: [
				{
					type: 'text',
					text: `Open screenshot in DevHarbour: ${url} (expires ${view.expiresAt}). ${where}`
				}
			],
			structuredContent: { url, expiresAt: view.expiresAt, ...shape }
		};
	}
	if (delivery === 'file' && sinks.files) {
		const file = sinks.files.issue(grant, image);
		return {
			content: [
				{
					type: 'text',
					text: `Screenshot captured. Download it with the authenticated DevHarbour connection. ${where}`
				}
			],
			structuredContent: { file, ...shape }
		};
	}
	if (image.length > 750_000)
		throw new ScreenshotError(
			'Screenshot exceeds the MCP image size limit. Use authenticated file delivery, choose a lower quality or a crop, or download from the dashboard.',
			502
		);
	return {
		content: [
			{ type: 'text', text: where },
			{ type: 'image', data: image.toString('base64'), mimeType: 'image/jpeg' }
		],
		structuredContent: shape
	};
}

/** Start or inspect a recording on the authenticated listener that owns it. */
async function recordingTool(
	name: string,
	input: unknown,
	describe: (target: string | undefined, detail: string) => void,
	links: AuditLinks
): Promise<ToolResult> {
	const recordings = recordingScope.getStore();
	if (!recordings)
		throw new ToolInputError('Display recording requires the authenticated MCP listener.');
	if (name !== 'start_display_recording') {
		const stop = name === 'stop_display_recording';
		const args = argumentsOf(input, stop ? ['recording_id'] : ['recording_id', 'delivery']);
		const delivery = args.delivery ?? 'file';
		if (delivery !== 'file' && delivery !== 'public')
			throw new ToolInputError('delivery must be file or public');
		const origin = publicRecordingOrigin.getStore();
		if (delivery === 'public' && !origin)
			throw new ToolInputError(
				'The operator has not enabled public recording links on this listener.'
			);
		const id = text(args, 'recording_id', true, 64);
		describe(
			undefined,
			name === 'stop_display_recording' ? 'Stop display recording' : 'Check display recording'
		);
		const status = await recordings.status(id, stop);
		if (delivery !== 'public' || !origin || status.status !== 'ready') return success(status);
		const file = recordings.publicFile(id);
		const url = new URL(file.path, origin).href;
		return {
			content: [
				{ type: 'text', text: `One-time recording download: ${url} (expires ${file.expiresAt}).` }
			],
			structuredContent: { ...status, file: { ...file, url } }
		};
	}
	const args = argumentsOf(input, ['target_id', 'max_seconds', 'fps', 'crop']);
	const id = text(args, 'target_id', true, 64);
	const seconds =
		integer(args, 'max_seconds', RECORDING_LIMITS.seconds) ?? RECORDING_LIMITS.defaultSeconds;
	const fps = integer(args, 'fps', RECORDING_LIMITS.fps) ?? RECORDING_LIMITS.defaultFps;
	if (!seconds || !fps) throw new ToolInputError('max_seconds and fps must be at least 1.');
	const crop = parseCrop(args.crop);
	const grant = await liveGrant(id);
	links.grantId = grant.id;
	describe(grant.containerName, `Record display for up to ${seconds}s at ${fps} fps`);
	if (!screenshotGrantIsCurrent(grant))
		throw new BrainAccessError(
			'The operator did not allow screenshots for this grant or access ended.',
			403
		);
	const authorize = async () => {
		if ((await liveGrant(id)) !== grant || !screenshotGrantIsCurrent(grant))
			throw new BrainAccessError('Display recording access ended.', 410);
	};
	if (grant.kind === 'browser')
		return success(
			recordings.start(grant, undefined, { seconds, fps, crop }, authorize, (region, signal) =>
				openBrowserFrames(grant.id, region, signal)
			)
		);
	const info = await brainDocker().getContainer(grant.containerId).inspect();
	if (
		info.Id !== grant.containerId ||
		!info.State.Running ||
		info.State.StartedAt !== grant.startedAt
	)
		throw new BrainAccessError('The container run changed. Ask the operator for a new grant.', 410);
	return success(recordings.start(grant, info, { seconds, fps, crop }, authorize));
}

/** Refuse shell tools for a browser target, which has no shell. */
function shellTarget(grant: BrainGrant): BrainGrant {
	if (grant.kind === 'browser')
		throw new ToolInputError(
			'This target is a DevHarbour browser without a shell. Use capture_screenshot, interact_display, navigate_browser or a display recording.'
		);
	return grant;
}

/** Open a dashboard path in a granted browser. Requires the input permission. */
async function navigationTool(
	input: unknown,
	describe: (target: string | undefined, detail: string) => void,
	links: AuditLinks
): Promise<ToolResult> {
	const args = argumentsOf(input, ['target_id', 'path']);
	const targetId = text(args, 'target_id', true, 64);
	const path = text(args, 'path', true, 2048);
	const grant = await liveGrant(targetId);
	links.grantId = grant.id;
	describe(grant.containerName, `Open ${path}`);
	if (grant.kind !== 'browser')
		throw new ToolInputError('navigate_browser needs a browser target from list_targets.');
	if (!grant.allowInput)
		throw new BrainAccessError('The operator did not allow input for this browser grant.', 403);
	const page = await navigateBrowser(grant.id, path, async () => {
		const current = await liveGrant(targetId);
		if (current !== grant || !current.allowInput || !screenshotGrantIsCurrent(current))
			throw new BrainAccessError('Browser input access ended.', 410);
	});
	return success({ target_id: grant.id, ...page, ...grantExpiry(grant.id) });
}

/** Read the controls of a browser page, or act on them and read it again. */
async function pageTool(
	act: boolean,
	input: unknown,
	describe: (target: string | undefined, detail: string) => void,
	links: AuditLinks
): Promise<ToolResult> {
	const name = act ? 'act_in_browser' : 'read_browser_page';
	const args = argumentsOf(input, act ? ['target_id', 'actions', 'settle_ms'] : ['target_id']);
	const targetId = text(args, 'target_id', true, 64);
	const actions = act ? parsePageActions(args.actions) : [];
	const settleMs = args.settle_ms ?? SETTLE_DEFAULT_MS;
	if (
		!Number.isInteger(settleMs) ||
		(settleMs as number) < 0 ||
		(settleMs as number) > SETTLE_MAX_MS
	)
		throw new ToolInputError(`settle_ms must be an integer from 0 to ${SETTLE_MAX_MS}`);
	const grant = await liveGrant(targetId);
	links.grantId = grant.id;
	describe(
		grant.containerName,
		act ? `Act in page: ${actions.map((a) => a.type).join(', ')}` : 'Read page'
	);
	if (grant.kind !== 'browser')
		throw new ToolInputError(`${name} needs a browser target from list_targets.`);
	if (!grant.allowScreenshot)
		throw new BrainAccessError('The operator did not allow screenshots for this grant.', 403);
	if (!act)
		return { content: [{ type: 'text', text: formatPageRead(await readBrowserPage(grant.id)) }] };
	if (!grant.allowInput)
		throw new BrainAccessError('The operator did not allow input for this browser grant.', 403);
	const result = await actInBrowser(grant.id, actions, {
		settleMs: settleMs as number,
		authorize: async () => {
			const current = await liveGrant(targetId);
			if (current !== grant || !current.allowInput || !screenshotGrantIsCurrent(current))
				throw new BrainAccessError('Browser input access ended.', 410);
		}
	});
	return {
		content: [
			{ type: 'text', text: `Done: ${result.done.join('; ')}.\n\n${formatPageRead(result.read)}` }
		]
	};
}

async function runTool(
	name: string,
	input: unknown,
	describe: (target: string | undefined, detail: string) => void,
	links: AuditLinks
): Promise<ToolResult> {
	if (name === 'prepare_file_upload') {
		const args = argumentsOf(input, ['target_id', 'filename', 'size_bytes']);
		const target = text(args, 'target_id', true, 64);
		const grant = await liveGrant(target);
		links.grantId = grant.id;
		describe(grant.containerName, 'Prepare one inbox upload');
		const scope = uploadScope.getStore();
		if (!scope) throw new BrainAccessError('Configure an HTTPS MCP endpoint to upload files.', 409);
		const ticket = scope.tickets.issue(grant, args.filename, args.size_bytes);
		return success({
			upload_url: scope.origin + ticket.path,
			http_method: 'PUT',
			content_type: 'application/octet-stream',
			expires_at: ticket.expiresAt
		});
	}
	if (name === 'capture_screenshot' || name === 'interact_display')
		return displayTool(name === 'interact_display', input, describe, links);
	if (['start_display_recording', 'get_display_recording', 'stop_display_recording'].includes(name))
		return recordingTool(name, input, describe, links);
	if (name === 'navigate_browser') return navigationTool(input, describe, links);
	if (name === 'read_browser_page' || name === 'act_in_browser')
		return pageTool(name === 'act_in_browser', input, describe, links);
	if (name === 'list_targets') {
		argumentsOf(input, []);
		pruneExpiredGrants();
		const targets = [...brainState.grants.values()]
			.filter((grant) => grant.artifactAgent !== 'Brimi')
			.map((grant) => {
				const view = grantView(grant);
				return {
					target_id: view.id,
					...(view.allowScreenshot ? { screenshot_allowed: true } : {}),
					...(view.allowInput ? { input_allowed: true } : {}),
					name: view.containerName,
					kind: view.kind,
					...(view.composeProject ? { compose_project: view.composeProject } : {}),
					...(view.composeService ? { compose_service: view.composeService } : {}),
					...(view.localFolder ? { workspace: view.localFolder } : {}),
					user: view.user,
					...(view.intent ? { intent: view.intent } : {}),
					...(view.workdir ? { workdir: view.workdir } : {}),
					...(grant.kind === 'browser' ? { location: browserLocation(grant.id) } : {}),
					...(grant.automatic ? { automatic: true } : {}),
					expires_at: view.expiresAt,
					seconds_left: secondsLeft(grant),
					...timeRequestResult(grant),
					running_executions: view.runningExecutions,
					shells: shellsOf(grant.id).map((execution) => {
						const shell = shellView(shellOf(execution));
						return {
							shell_id: execution.id,
							name: shell.name,
							ready: shell.ready,
							busy: shell.busy,
							controller: execution.controller,
							...(shell.cwd === undefined ? {} : { cwd: shell.cwd })
						};
					})
				};
			});
		const autogrant = autograntEnabled();
		const browserHeld = [...brainState.grants.values()].some((grant) => grant.kind === 'browser');
		const available = autogrant
			? [
					...(await autograntCandidates()).map((candidate) => ({
						id: candidate.id,
						name: candidate.name,
						kind: candidate.kind,
						...(candidate.workspace ? { workspace: candidate.workspace } : {}),
						...(candidate.composeProject ? { compose_project: candidate.composeProject } : {}),
						...(candidate.composeService ? { compose_service: candidate.composeService } : {})
					})),
					...(brainState.gateway && !browserHeld
						? [{ id: AUTOGRANT_BROWSER, name: 'DevHarbour browser', kind: 'browser' }]
						: [])
				]
			: [];
		describe(undefined, `${targets.length} targets, ${available.length} available`);
		return success({ targets, autogrant, ...(autogrant ? { available } : {}) });
	}
	if (name === 'acquire_access') {
		const args = argumentsOf(input, ['target', 'minutes']);
		const ref = text(args, 'target', true, 128);
		const minutes = args.minutes ?? 60;
		describe(ref, `automatic access for ${String(minutes)} minutes`);
		if (!BRAIN_GRANT_MINUTES.includes(minutes as BrainGrantMinutes))
			throw new ToolInputError(`minutes must be one of ${BRAIN_GRANT_MINUTES.join(', ')}`);
		const grant = await acquireAccess(ref, minutes as BrainGrantMinutes);
		links.grantId = grant.id;
		return success({
			target_id: grant.id,
			name: grant.containerName,
			kind: grant.kind,
			user: grant.user,
			...(grant.workdir ? { workdir: grant.workdir } : {}),
			...(grant.automatic ? { automatic: true } : {}),
			expires_at: new Date(grant.expiresAt).toISOString(),
			seconds_left: secondsLeft(grant),
			message:
				'Work only inside this target for the user task. Do not act on the host or other containers through its sockets, mounts or credentials. Call release_access when done.'
		});
	}
	if (name === 'release_access') {
		const args = argumentsOf(input, ['target_id']);
		const targetId = text(args, 'target_id', true, 64);
		const grant = brainState.grants.get(targetId);
		describe(grant?.containerName ?? targetId, 'release access');
		if (!grant || grant.artifactAgent === 'Brimi')
			throw new BrainAccessError('Unknown or expired target_id. Call list_targets.', 404);
		links.grantId = grant.id;
		revokeGrant(grant.id, 'Released by Brain');
		return success({
			target_id: grant.id,
			released: true,
			...(grant.automatic ? { automatic: true } : {})
		});
	}
	if (name === 'open_shell') {
		const args = argumentsOf(input, ['target_id', 'name', 'workdir', 'wait_seconds']);
		const targetId = text(args, 'target_id', true, 64);
		const shellName = text(args, 'name', false, 32);
		const workdir = text(args, 'workdir', false);
		const wait = integer(args, 'wait_seconds', MAX_WAIT_SECONDS) ?? 15;
		describe(
			brainState.grants.get(targetId)?.containerName ?? targetId,
			`open shell ${shellName ?? '(default name)'}`
		);
		const grant = shellTarget(await liveGrant(targetId));
		const execution = await openShell(grant, { name: shellName, workdir });
		links.executionId = execution.id;
		await waitForPrompt(execution, wait * 1000);
		return success({ ...outputResult(execution, 0), name: execution.shell?.name });
	}
	if (name === 'execute') {
		const args = argumentsOf(input, [
			'target_id',
			'command',
			'goal',
			'intent',
			'shell_id',
			'workdir',
			'interactive',
			'wait_seconds'
		]);
		const targetId = text(args, 'target_id', true, 64);
		const command = text(args, 'command', true, EXECUTION_LIMITS.command);
		if (typeof args.goal === 'string') links.goal = args.goal.trim().slice(0, GOAL_LIMIT);
		const intent = text(args, 'intent', false, GOAL_LIMIT)?.trim();
		const shellId = text(args, 'shell_id', false, 64);
		const workdir = text(args, 'workdir', false);
		const interactive = flag(args, 'interactive');
		const wait = integer(args, 'wait_seconds', MAX_WAIT_SECONDS) ?? 20;
		if (shellId !== undefined) {
			const shellExecution = brainState.executions.get(shellId);
			describe(
				shellExecution?.containerName ?? brainState.grants.get(targetId)?.containerName ?? targetId,
				`${shellExecution?.shell?.name ?? shellId}: ${command}`
			);
			if (workdir !== undefined || interactive !== undefined)
				throw new ToolInputError(
					'workdir and interactive do not apply to a shell. Use cd in the shell instead.'
				);
			const goal = goalOf(args);
			const execution = await ownedExecution(shellId);
			if (execution.grantId !== targetId)
				throw new ToolInputError('shell_id belongs to another target_id');
			links.executionId = execution.id;
			const current = await runInShell(execution, command, goal);
			// Only an accepted command may update the intent of its live grant.
			if (intent !== undefined) {
				const grant = brainState.grants.get(execution.grantId);
				if (grant) grant.intent = intent || undefined;
			}
			links.commandId = current.id;
			await waitForCommand(execution, current, wait * 1000);
			const page = commandOutput(execution, current);
			return success({
				execution_id: execution.id,
				shell_id: execution.id,
				target_id: execution.grantId,
				command_id: current.id,
				status: current.status,
				shell_status: execution.status,
				controller: execution.controller,
				...(current.exitCode === undefined ? {} : { exit_code: current.exitCode }),
				...(current.cwd === undefined ? {} : { cwd: current.cwd }),
				output: page.text,
				cursor: page.cursor,
				next_cursor: page.nextCursor,
				truncated_before: page.truncatedBefore,
				more_output: page.more,
				...grantExpiry(execution.grantId)
			});
		}
		describe(brainState.grants.get(targetId)?.containerName ?? targetId, command);
		const goal = goalOf(args);
		const grant = shellTarget(await liveGrant(targetId));
		const execution = await startExecution(grant, {
			command,
			goal,
			workdir,
			interactive: interactive ?? false
		});
		if (intent !== undefined) grant.intent = intent || undefined;
		links.executionId = execution.id;
		await waitUntilSettled(execution, wait * 1000);
		return success(outputResult(execution, 0));
	}
	if (name === 'read_output') {
		const args = argumentsOf(input, ['execution_id', 'cursor', 'wait_seconds']);
		const executionId = text(args, 'execution_id', true, 64);
		const cursor = integer(args, 'cursor', Number.MAX_SAFE_INTEGER);
		const wait = integer(args, 'wait_seconds', MAX_WAIT_SECONDS) ?? 0;
		describe(brainState.executions.get(executionId)?.containerName, executionId);
		linkExecution(links, executionId);
		const execution = await ownedExecution(executionId);
		await waitForOutput(execution, cursor ?? 0, wait * 1000);
		return success(outputResult(execution, cursor));
	}
	if (name === 'write_stdin') {
		const args = argumentsOf(input, ['execution_id', 'input', 'close_stdin']);
		const executionId = text(args, 'execution_id', true, 64);
		const value = text(args, 'input', true, EXECUTION_LIMITS.input);
		const close = flag(args, 'close_stdin') ?? false;
		// Record the length only: stdin can carry secrets.
		describe(
			brainState.executions.get(executionId)?.containerName,
			`${executionId}: ${value.length} characters${close ? ', then end-of-file' : ''}`
		);
		linkExecution(links, executionId);
		const execution = await ownedExecution(executionId);
		writeInput(execution, value, close);
		return success({ execution_id: execution.id, written: value.length, stdin_closed: close });
	}
	if (name === 'cancel_execution') {
		const args = argumentsOf(input, ['execution_id']);
		const executionId = text(args, 'execution_id', true, 64);
		describe(brainState.executions.get(executionId)?.containerName, executionId);
		linkExecution(links, executionId);
		const execution = await ownedExecution(executionId);
		const status = await stopExecutionForBrain(execution);
		return success({ execution_id: execution.id, status, confirmed: status === 'stopped' });
	}
	if (name === 'request_more_time') {
		const args = argumentsOf(input, ['target_id', 'minutes', 'reason']);
		const targetId = text(args, 'target_id', true, 64);
		const reason = text(args, 'reason', false, GOAL_LIMIT)?.trim();
		const minutes = args.minutes;
		describe(
			brainState.grants.get(targetId)?.containerName ?? targetId,
			`${String(minutes)} minutes: ${reason ?? ''}`
		);
		if (!BRAIN_GRANT_MINUTES.includes(minutes as BrainGrantMinutes))
			throw new ToolInputError(`minutes must be one of ${BRAIN_GRANT_MINUTES.join(', ')}`);
		if (!reason)
			throw new ToolInputError(
				'reason is required: one short sentence that tells the operator why you need more time'
			);
		const grant = await liveGrant(targetId);
		links.grantId = grant.id;
		if (extendAutomaticGrant(grant, minutes as BrainGrantMinutes))
			return success({
				target_id: grant.id,
				status: 'extended',
				minutes,
				expires_at: new Date(grant.expiresAt).toISOString(),
				seconds_left: secondsLeft(grant),
				message: 'Autogrant extended the grant.'
			});
		requestTime(grant, minutes as BrainGrantMinutes, reason);
		return success({
			target_id: grant.id,
			status: 'pending',
			minutes,
			expires_at: new Date(grant.expiresAt).toISOString(),
			seconds_left: secondsLeft(grant),
			message:
				'The operator sees the request. Access changes only if the operator extends the grant.'
		});
	}
	throw new ToolInputError(`Unknown tool: ${name}`);
}

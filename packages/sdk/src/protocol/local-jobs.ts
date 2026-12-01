import { z } from "zod";

export const LocalBashJobSchema = z.object({
	job_id: z.string(),
	command: z.string(),
	cwd: z.string(),
	status: z.enum(["starting", "running", "exited", "failed", "stopped"]),
	url: z.string().optional(),
	exit_code: z.number().int().nullable().optional(),
	error_tail: z.string().optional(),
});
export type LocalBashJob = z.infer<typeof LocalBashJobSchema>;

export const LocalBashJobLogsSchema = z.object({
	job: LocalBashJobSchema,
	stdout: z.string(),
	stderr: z.string(),
	truncated: z.boolean(),
});
export type LocalBashJobLogs = z.infer<typeof LocalBashJobLogsSchema>;

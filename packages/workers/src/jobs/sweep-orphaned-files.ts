import { sweepOrphanedFiles } from "@ecehive/features";
import { getLogger } from "@ecehive/logger";
import { CronJob } from "cron";

const logger = getLogger("workers:sweep-orphaned-files");

/**
 * Removes stored files left behind by interrupted uploads or failed deletes.
 * Runs hourly.
 */
export async function sweepOrphanedFilesTask(): Promise<void> {
	try {
		for (const result of await sweepOrphanedFiles()) {
			if (result.orphanObjectsDeleted > 0 || result.orphanRowsDeleted > 0) {
				logger.info("Removed orphaned files", result);
			}
		}
	} catch (err) {
		logger.error("Failed to sweep orphaned files", {
			error: err instanceof Error ? err.message : String(err),
		});
	}
}

export const sweepOrphanedFilesJob = new CronJob(
	"17 * * * *",
	sweepOrphanedFilesTask,
);

import { getLogger } from "@ecehive/logger";
import { autoTurnOffControlPointsJob } from "./jobs/auto-turn-off-control-points";
import { cleanupExpiredCodesJob } from "./jobs/cleanup-expired-codes";
import { endOldSessionsJob } from "./jobs/end-old-sessions";
import { sendShiftIssueNoticesJob } from "./jobs/send-shift-issue-notices";
import { sendSuspensionNoticesJob } from "./jobs/send-suspension-notices";
import { sweepOrphanedFilesJob } from "./jobs/sweep-orphaned-files";
import { updateShiftAttendanceJob } from "./jobs/update-shift-attendance";

const logger = getLogger("workers");

export function start() {
	updateShiftAttendanceJob.start();
	endOldSessionsJob.start();
	cleanupExpiredCodesJob.start();
	sendSuspensionNoticesJob.start();
	sendShiftIssueNoticesJob.start();
	autoTurnOffControlPointsJob.start();
	sweepOrphanedFilesJob.start();
	logger.info("Background workers initialized", {
		jobs: [
			"updateShiftAttendance",
			"endOldSessions",
			"cleanupExpiredCodes",
			"sendSuspensionNotices",
			"sendShiftIssueNotices",
			"autoTurnOffControlPoints",
			"sweepOrphanedFiles",
		],
	});
}

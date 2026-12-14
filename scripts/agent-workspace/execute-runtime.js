"use strict";

const executor = require("./execute");

module.exports = {
  validateCommitSha: executor.validateCommitSha,
  validateExecutionProfile: executor.validateExecutionProfile,
  loadTask: executor.loadTask,
  taskEnvironment: executor.taskEnvironment,
  runCommand: executor.runCommand,
  validateResult: executor.validateResult
};

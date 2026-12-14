'use strict';
/**
 * core/drivers/index.js - اختيار مشغّل الاستضافة المناسب.
 */
const { ProcessDriver } = require('./processDriver');
const { DockerDriver } = require('./dockerDriver');

function createDriver(kind, options) {
  if (kind === 'docker') return new DockerDriver(options);
  return new ProcessDriver(options);
}

module.exports = { createDriver, ProcessDriver, DockerDriver };

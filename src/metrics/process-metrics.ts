import { getHeapSpaceStatistics } from 'node:v8';

import type { Meter } from '@opentelemetry/api';

/** Observes the process, with the names of the OpenTelemetry conventions. Node.js is read when the metrics are collected. */
export function observeProcess(meter: Meter): void {
  meter.createObservableCounter('process.cpu.time', { unit: 's' }).addCallback((result) => {
    const { user, system } = process.cpuUsage();
    result.observe(user / 1e6, { 'cpu.mode': 'user' });
    result.observe(system / 1e6, { 'cpu.mode': 'system' });
  });

  meter.createObservableUpDownCounter('process.memory.usage', { unit: 'By' }).addCallback((result) => {
    result.observe(process.memoryUsage.rss());
  });

  meter.createObservableUpDownCounter('v8js.memory.heap.used', { unit: 'By' }).addCallback((result) => {
    for (const space of getHeapSpaceStatistics()) {
      result.observe(space.space_used_size, { 'v8js.heap.space.name': space.space_name });
    }
  });

  meter.createObservableCounter('nodejs.eventloop.time', { unit: 's' }).addCallback((result) => {
    const { active, idle } = performance.eventLoopUtilization();
    result.observe(active / 1000, { 'nodejs.eventloop.state': 'active' });
    result.observe(idle / 1000, { 'nodejs.eventloop.state': 'idle' });
  });
}

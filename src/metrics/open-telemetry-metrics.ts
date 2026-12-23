import type { IMetrics, MetricTags } from '@jsisques/ddd-kit/application';
import type { Counter, Histogram, Meter } from '@opentelemetry/api';
import { PrometheusExporter, PrometheusSerializer } from '@opentelemetry/exporter-prometheus';
import { MeterProvider, type IMetricReader } from '@opentelemetry/sdk-metrics';

/** Records in instruments of OpenTelemetry, created on first use, and writes them in the text format of Prometheus. */
export class OpenTelemetryMetrics implements IMetrics {
  // The route of the module serves the metrics, not the server of the exporter.
  private readonly exporter = new PrometheusExporter({ preventServerStart: true });
  // Without target_info and scope labels, which would say the same for every metric.
  private readonly serializer = new PrometheusSerializer(undefined, false, undefined, true, true);
  private readonly provider: MeterProvider;
  readonly meter: Meter;
  private readonly counters = new Map<string, Counter>();
  private readonly histograms = new Map<string, Histogram>();

  constructor(readers: IMetricReader[] = []) {
    this.provider = new MeterProvider({ readers: [this.exporter, ...readers] });
    this.meter = this.provider.getMeter('@jsisques/nestjs-kit');
  }

  increment(name: string, tags?: MetricTags): void {
    let counter = this.counters.get(name);
    if (!counter) this.counters.set(name, (counter = this.meter.createCounter(name)));
    counter.add(1, tags);
  }

  observe(name: string, value: number, tags?: MetricTags): void {
    let histogram = this.histograms.get(name);
    if (!histogram) this.histograms.set(name, (histogram = this.meter.createHistogram(name)));
    histogram.record(value, tags);
  }

  /** Sends what is pending to the readers and shuts them down. */
  shutdown(): Promise<void> {
    return this.provider.shutdown();
  }

  async serialize(): Promise<string> {
    const { resourceMetrics } = await this.exporter.collect();
    return this.serializer.serialize(resourceMetrics);
  }
}

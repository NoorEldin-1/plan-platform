/**
 * A stand-in for `components/charts/echarts-core` in unit tests: jsdom has no layout, so a real ECharts instance
 * would draw nothing useful. It records what the component asked for.
 */
export interface FakeInstance {
  el: Element;
  options: unknown[];
  disposed: boolean;
}

export const fakeInstances: FakeInstance[] = [];

export const echarts = {
  init(el: Element): {
    setOption(o: unknown): void;
    resize(): void;
    dispose(): void;
  } {
    const inst: FakeInstance = { el, options: [], disposed: false };
    fakeInstances.push(inst);
    return {
      setOption: (o) => void inst.options.push(o),
      resize: () => undefined,
      dispose: () => {
        inst.disposed = true;
      },
    };
  },
};

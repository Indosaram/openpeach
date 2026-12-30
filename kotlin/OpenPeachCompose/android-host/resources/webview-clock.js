// Gives a page the device's clock where it isn't this computer's: Date, which everything a page does with the time goes by.
((ahead) => {
  const real = Date;
  const computer = real.now;
  const now = { now: () => computer() + ahead }.now;
  Object.defineProperty(real, 'now', { value: now, writable: true, configurable: true });
  self.Date = new Proxy(real, {
    apply: () => new real(now()).toString(),
    construct: (target, given, made) => Reflect.construct(target, given.length ? given : [now()], made),
  });
  Object.defineProperty(real.prototype, 'constructor', { value: self.Date, writable: true, configurable: true });
})
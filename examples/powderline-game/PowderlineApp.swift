import SwiftUI

@main
struct PowderlineApp: App {
    var body: some Scene {
        WindowGroup {
            PowderlineGameView()
        }
    }
}

struct PowderlineGameView: View {
    @State private var engine = PowderlineEngine()

    var body: some View {
        TimelineView(.animation) { context in
            let _ = engine.step(at: context.date)
            ZStack {
                Canvas { graphics, size in
                    engine.render(into: &graphics, size: size)
                }
                .ignoresSafeArea()

                VStack(spacing: 0) {
                    // Top HUD bar
                    HStack(alignment: .top) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("POWDERLINE")
                                .font(.caption)
                                .fontWeight(.bold)
                                .foregroundColor(.white.opacity(0.85))
                            Text("\(engine.score)")
                                .font(.largeTitle)
                                .fontWeight(.heavy)
                                .foregroundColor(.white)
                            Text("BEST \(engine.bestScore)")
                                .font(.caption2)
                                .fontWeight(.semibold)
                                .foregroundColor(.white.opacity(0.8))
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(Color.black.opacity(0.32))
                        .cornerRadius(14)

                        Spacer()

                        VStack(alignment: .trailing, spacing: 6) {
                            HStack(spacing: 6) {
                                Text("\(engine.combo)x COMBO")
                                    .font(.caption)
                                    .fontWeight(.bold)
                                    .foregroundColor(Color(red: 1.0, green: 0.88, blue: 0.35))
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 5)
                                    .background(Color.black.opacity(0.38))
                                    .cornerRadius(10)

                                Button("Reset") {
                                    engine.reset()
                                }
                                .font(.caption)
                                .fontWeight(.semibold)
                                .foregroundColor(.white)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                                .background(Color.white.opacity(0.22))
                                .cornerRadius(10)
                            }

                            Text("\(Int(engine.speed * 0.24)) km/h")
                                .font(.caption2)
                                .fontWeight(.semibold)
                                .foregroundColor(.white.opacity(0.85))
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(Color.black.opacity(0.28))
                                .cornerRadius(8)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 54)

                    // Trick callout banner
                    if engine.calloutTimer > 0 {
                        Text(engine.calloutText)
                            .font(.headline)
                            .fontWeight(.heavy)
                            .foregroundColor(.white)
                            .padding(.horizontal, 16)
                            .padding(.vertical, 8)
                            .background(Color(red: 0.98, green: 0.42, blue: 0.20).opacity(0.92))
                            .cornerRadius(20)
                            .padding(.top, 14)
                    }

                    Spacer()

                    // Thumb-friendly bottom game controls (iPhone multi-touch ready)
                    HStack(spacing: 12) {
                        Button(action: {
                            engine.triggerJump()
                        }) {
                            VStack(spacing: 2) {
                                Text("JUMP")
                                    .font(.headline)
                                    .fontWeight(.heavy)
                                Text(engine.isAirborne ? "GRAB" : "LAUNCH")
                                    .font(.caption2)
                                    .fontWeight(.semibold)
                            }
                            .foregroundColor(.white)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 16)
                            .background(Color(red: 0.14, green: 0.56, blue: 0.95).opacity(0.92))
                            .cornerRadius(18)
                        }

                        Button(action: {
                            engine.triggerTrick(.backflip)
                        }) {
                            VStack(spacing: 2) {
                                Text("FLIP")
                                    .font(.headline)
                                    .fontWeight(.heavy)
                                Text("+\(TrickConfig.backflipPoints)")
                                    .font(.caption2)
                                    .fontWeight(.semibold)
                            }
                            .foregroundColor(.white)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 16)
                            .background(Color(red: 0.98, green: 0.40, blue: 0.22).opacity(0.94))
                            .cornerRadius(18)
                        }

                        Button(action: {
                            engine.triggerTrick(.spin360)
                        }) {
                            VStack(spacing: 2) {
                                Text("360")
                                    .font(.headline)
                                    .fontWeight(.heavy)
                                Text("+\(TrickConfig.spin360Points)")
                                    .font(.caption2)
                                    .fontWeight(.semibold)
                            }
                            .foregroundColor(.white)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 16)
                            .background(Color(red: 0.54, green: 0.34, blue: 0.94).opacity(0.92))
                            .cornerRadius(18)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 34)
                }
            }
        }
    }
}

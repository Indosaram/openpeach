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
        TimelineView(.animation) { timeline in
            let _ = engine.step(at: timeline.date)
            ZStack {
                ZStack {
                    LinearGradient(
                        stops: SlopeRenderer.palette.sky,
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    Canvas { context, size in
                        SlopeRenderer(engine: engine, size: size).draw(in: &context)
                    }
                }
                .ignoresSafeArea()

                GameHUD(engine: engine)
            }
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { _ in engine.pressBegan() }
                    .onEnded { _ in engine.pressEnded() }
            )
        }
    }
}

struct GameHUD: View {
    let engine: PowderlineEngine

    var body: some View {
        VStack(spacing: 0) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 0) {
                    Text("\(engine.score)")
                        .font(.system(size: 40, weight: .bold, design: .rounded))
                        .foregroundColor(.white.opacity(0.96))
                    HStack(spacing: 6) {
                        Circle()
                            .fill(SlopeRenderer.palette.coin)
                            .frame(width: 9, height: 9)
                        Text("\(engine.coins)")
                            .font(.system(size: 15, weight: .semibold, design: .rounded))
                            .foregroundColor(.white.opacity(0.85))
                    }
                }
                Spacer()
                if engine.combo > 1 {
                    Text("\(engine.combo)x")
                        .font(.system(size: 19, weight: .bold, design: .rounded))
                        .foregroundColor(.white)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 7)
                        .background(Capsule().fill(Color.black.opacity(0.24)))
                }
            }
            .padding(.horizontal, 24)
            .padding(.top, 10)

            if let popup = engine.popup {
                TrickPopupView(popup: popup)
                    .padding(.top, 44)
            }

            Spacer()

            if engine.hintOpacity > 0 {
                Text("Tap to jump · Hold to backflip")
                    .font(.system(size: 15, weight: .medium, design: .rounded))
                    .foregroundColor(.white.opacity(0.92))
                    .padding(.horizontal, 18)
                    .padding(.vertical, 10)
                    .background(Capsule().fill(Color.black.opacity(0.26)))
                    .padding(.bottom, 28)
                    .opacity(engine.hintOpacity)
            }
        }
    }
}

struct TrickPopupView: View {
    let popup: TrickPopup

    private var appear: Double { min(1, popup.age / 0.16) }
    private var fade: Double { min(1, (TrickPopup.duration - popup.age) / 0.35) }

    var body: some View {
        VStack(spacing: 2) {
            raised(popup.title, size: 30, color: .white)
            raised(popup.detail, size: 21, color: SlopeRenderer.palette.coin)
        }
        .scaleEffect(0.7 + 0.3 * appear)
        .offset(y: -18 * (1 - fade))
        .opacity(min(appear, fade))
    }

    /// Light text over a bright sky needs its own dark edge to stay readable.
    private func raised(_ text: String, size: CGFloat, color: Color) -> some View {
        let label = Text(text).font(.system(size: size, weight: .heavy, design: .rounded))
        return ZStack {
            label.foregroundColor(.black.opacity(0.30 * min(appear, fade))).offset(y: 2)
            label.foregroundColor(color)
        }
    }
}

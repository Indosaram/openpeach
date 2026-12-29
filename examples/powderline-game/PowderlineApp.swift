import SwiftUI
import UIKit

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
        GeometryReader { proxy in
            TimelineView(.animation) { timeline in
                let _ = engine.step(at: timeline.date)
                GameHUD(engine: engine)
                    .padding(.top, proxy.safeAreaInsets.top)
                    .padding(.bottom, proxy.safeAreaInsets.bottom)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(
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
                    )
                    .gesture(
                        DragGesture(minimumDistance: 0)
                            .onChanged { value in
                                // The bars at the top and bottom belong to the buttons.
                                let band = HUDStyle.slope(of: UIScreen.main.bounds.height)
                                if band.contains(value.startLocation.y) { engine.pressBegan() }
                            }
                            .onEnded { _ in engine.pressEnded() }
                    )
            }
            .ignoresSafeArea()
        }
    }
}

enum HUDStyle {
    static let ink = Color(red: 0.09, green: 0.13, blue: 0.24)
    static let dial = Color(red: 0.20, green: 0.25, blue: 0.33)
    static let accent = Color(red: 1.0, green: 0.93, blue: 0.24)

    /// The part of the screen where a touch means "jump".
    static func slope(of height: CGFloat) -> ClosedRange<CGFloat> {
        height * 0.14...height * 0.80
    }
}

struct GameHUD: View {
    let engine: PowderlineEngine

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                HStack(spacing: 12) {
                    PeaksMark()
                        .fill(HUDStyle.accent)
                        .frame(width: 24, height: 14)
                    Text("\(engine.score)")
                        .font(.system(size: 18, weight: .bold, design: .rounded))
                        .foregroundColor(.white)
                }
                .frame(minWidth: 74)
                .frame(height: 42)
                .padding(.horizontal, 15)
                .background(Capsule().fill(HUDStyle.ink))
                Spacer()
                HStack(spacing: 7) {
                    ForEach(0..<4, id: \.self) { i in
                        Rectangle()
                            .fill(i < engine.combo ? HUDStyle.accent : Color.white.opacity(0.55))
                            .frame(width: 7, height: 7)
                            .rotationEffect(Angle(degrees: 45))
                    }
                }
                Spacer()
                Button(action: { engine.togglePause() }) {
                    HStack(spacing: 5) {
                        if engine.isPaused {
                            PlayMark().fill(Color.white).frame(width: 14, height: 16).offset(x: 2)
                        } else {
                            Capsule().fill(Color.white).frame(width: 4, height: 16)
                            Capsule().fill(Color.white).frame(width: 4, height: 16)
                        }
                    }
                    .frame(width: 42, height: 42)
                    .background(Circle().fill(HUDStyle.ink))
                }
            }
            .padding(.horizontal, 17)
            .padding(.top, 4)

            if let popup = engine.popup {
                TrickBanner(popup: popup)
                    .padding(.top, 48)
            }

            Spacer()

            if engine.hintOpacity > 0 {
                Text("Tap to jump · Hold to backflip")
                    .font(.system(size: 15, weight: .medium))
                    .foregroundColor(.white.opacity(0.92))
                    .padding(.horizontal, 18)
                    .padding(.vertical, 10)
                    .background(Capsule().fill(HUDStyle.ink.opacity(0.6)))
                    .padding(.bottom, 18)
                    .opacity(engine.hintOpacity)
            }

            HStack {
                SteeringDial(engine: engine)
                Spacer()
                FlipButton(engine: engine)
            }
            .padding(.horizontal, 22)
            .padding(.bottom, 30)
        }
    }
}

/// Drag right to tuck and speed up, left to brake.
struct SteeringDial: View {
    let engine: PowderlineEngine

    var body: some View {
        HStack(spacing: 11) {
            ChevronMark().stroke(Color.white, lineWidth: 2.6).frame(width: 7, height: 13)
            Circle()
                .fill(engine.lean == 0 ? Color.white : HUDStyle.accent)
                .frame(width: 38, height: 38)
                .offset(x: 9 * engine.lean)
            ChevronMark().stroke(Color.white, lineWidth: 2.6).frame(width: 7, height: 13).scaleEffect(x: -1, y: 1)
        }
        .frame(width: 104, height: 104)
        .background(ControlDisc())
        .gesture(
            DragGesture(minimumDistance: 0)
                .onChanged { value in engine.steer(Double(value.location.x - 52) / 34) }
                .onEnded { _ in engine.steer(0) }
        )
    }
}

struct FlipButton: View {
    let engine: PowderlineEngine

    var body: some View {
        Button(action: { engine.flip() }) {
            VStack(spacing: 5) {
                FlipMark()
                    .stroke(Color.white, style: StrokeStyle(lineWidth: 3.2, lineCap: .round, lineJoin: .round))
                    .frame(width: 34, height: 34)
                Text("FLIP")
                    .font(.system(size: 15, weight: .heavy, design: .rounded))
                    .foregroundColor(.white)
            }
            .frame(width: 92, height: 92)
            .background(ControlDisc())
        }
    }
}

struct ControlDisc: View {
    var body: some View {
        Circle()
            .fill(HUDStyle.dial.opacity(0.94))
            .overlay(Circle().stroke(Color.white.opacity(0.75), lineWidth: 1.5).padding(2))
    }
}

/// Slanted trick banner: name on navy, points on yellow.
struct TrickBanner: View {
    let popup: TrickPopup

    private var appear: Double { min(1, popup.age / 0.14) }
    private var fade: Double { min(1, (TrickPopup.duration - popup.age) / 0.3) }

    var body: some View {
        HStack(spacing: -9) {
            Text(popup.title)
                .font(.system(size: 24, weight: .heavy, design: .rounded))
                .foregroundColor(.white)
                .padding(.leading, 24)
                .padding(.trailing, 20)
                .frame(height: 44)
                .background(SlantedPanel().fill(HUDStyle.ink))
            Text(popup.detail)
                .font(.system(size: 24, weight: .heavy, design: .rounded))
                .foregroundColor(HUDStyle.ink)
                .padding(.leading, 20)
                .padding(.trailing, 22)
                .frame(height: 44)
                .background(SlantedPanel().fill(HUDStyle.accent))
        }
        .fixedSize()
        .scaleEffect(0.8 + 0.2 * appear)
        .offset(x: -26 * (1 - appear))
        .opacity(min(appear, fade))
    }
}

// MARK: - Glyphs

struct SlantedPanel: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.minX + 11, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX - 11, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        path.closeSubpath()
        return path
    }
}

struct PeaksMark: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        for (left, top, right) in [(0.0, 0.0, 0.56), (0.52, 0.22, 1.0)] {
            path.move(to: CGPoint(x: rect.minX + rect.width * left, y: rect.maxY))
            path.addLine(to: CGPoint(x: rect.minX + rect.width * (left + 0.30), y: rect.minY + rect.height * top))
            path.addLine(to: CGPoint(x: rect.minX + rect.width * right, y: rect.maxY))
            path.closeSubpath()
        }
        return path
    }
}

struct PlayMark: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.minX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        path.closeSubpath()
        return path
    }
}

struct ChevronMark: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.maxX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.midY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        return path
    }
}

/// A counter-clockwise arrow turning around a snowboard.
struct FlipMark: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        let radius = min(rect.width, rect.height) / 2
        for i in 0...28 {
            let angle = -2.55 + Double(i) / 28 * 4.9
            let p = CGPoint(x: rect.midX + cos(angle) * radius, y: rect.midY + sin(angle) * radius)
            if i == 0 { path.move(to: p) } else { path.addLine(to: p) }
        }
        let tail = CGPoint(x: rect.midX + cos(-2.55) * radius, y: rect.midY + sin(-2.55) * radius)
        path.move(to: CGPoint(x: tail.x - 2, y: tail.y - 10))
        path.addLine(to: tail)
        path.addLine(to: CGPoint(x: tail.x + 10, y: tail.y + 1))
        path.move(to: CGPoint(x: rect.midX - 8, y: rect.midY + 4))
        path.addLine(to: CGPoint(x: rect.midX + 8, y: rect.midY - 4))
        return path
    }
}

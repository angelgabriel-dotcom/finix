export default function VerifyAnimation({ text = "Account created!" }) {
  return (
    <div style={{ textAlign: "center", padding: "20px 0" }}>
      <style>{`
        @keyframes pop { 0% { transform: scale(0); } 70% { transform: scale(1.2); } 100% { transform: scale(1); } }
        @keyframes draw { to { stroke-dashoffset: 0; } }
      `}</style>
      <svg width="90" height="90" viewBox="0 0 52 52" style={{ animation: "pop 0.5s ease-out" }}>
        <circle cx="26" cy="26" r="24" fill="none" stroke="var(--finix-accent, #c5f36a)" strokeWidth="3" />
        <path d="M14 27 l8 8 l16 -16" fill="none" stroke="var(--finix-accent, #c5f36a)" strokeWidth="4"
          strokeLinecap="round" strokeLinejoin="round"
          style={{ strokeDasharray: 40, strokeDashoffset: 40, animation: "draw 0.5s 0.4s forwards" }} />
      </svg>
      <p style={{ color: "#fff", marginTop: "12px" }}>{text}</p>
    </div>
  )
}

import { Component } from "react"

export default class AppErrorBoundary extends Component {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error) { console.error("Finix player render interrupted:", error?.name || "Error") }
  recover = () => {
    window.history.replaceState(null, "", "/home")
    this.setState({ failed: false })
  }
  render() {
    if (!this.state.failed) return this.props.children
    return <main className="player-recovery" data-player-recovery role="alert">
      <span className="recovery-brand">Finix</span>
      <h1>The player was interrupted</h1>
      <p>You can return to your music without refreshing the page.</p>
      <button type="button" onClick={this.recover}>Return to music</button>
    </main>
  }
}

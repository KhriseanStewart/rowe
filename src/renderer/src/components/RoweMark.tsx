import logo from '../assets/rowe-logo.png'

type RoweMarkProps = {
  className?: string
}

export default function RoweMark({ className = 'size-9' }: RoweMarkProps): React.JSX.Element {
  return <img src={logo} alt="Rowe" className={`object-contain ${className}`} />
}

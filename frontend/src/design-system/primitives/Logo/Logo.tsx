import styles from './Logo.module.css'

type LogoProps = {
  taille?: 'm' | 'l' | 'xl';
};

const classTypo = {
  m: 'typo-logo-m',
  l: 'typo-logo-l',
  xl: 'typo-logo-xl',
} as const;

export function Logo(props: LogoProps) {
  const { taille = 'l' } = props;
  return <span className={`${styles.logo} ${classTypo[taille]}`}>FLOOR</span>
}
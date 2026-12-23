import { Bouton } from '@/design-system';
import { Modale } from '@/design-system/composites/Modale';

type ModaleConfirmationProps = {
	titre: string;
	message: string;
	libelleConfirmer: string;
	libelleAnnuler: string;
	onConfirmer: () => void;
	onAnnuler: () => void;
};

// fenetre qui demande de confirmer une action (annuler / confirmer)
export function ModaleConfirmation(props: ModaleConfirmationProps) {
	const {titre, message, libelleConfirmer, libelleAnnuler, onConfirmer, onAnnuler} = props;

	return (
		<Modale
			open
			onClose={onAnnuler}
			title={titre}
			actions={
				<>
				<Bouton
					type="button"
					variante="secondaire"
					onClick={onAnnuler}>
						{libelleAnnuler}
				</Bouton>
				<Bouton
					type="button"
					variante="accent"
					onClick={onConfirmer}>
						{libelleConfirmer}
				</Bouton>
				</>
			}
		>
			<p className="typo-texte-base">{message}</p>
		</Modale>
	)
}

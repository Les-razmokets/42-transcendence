import { useEffect, useRef, type MouseEvent, type ReactNode, type SyntheticEvent } from "react";
import styles from "./Modale.module.css";

type ModaleProps = {
    open: boolean;
    onClose: () => void;
    title: string;
    beforeTitle?: ReactNode;
    children: ReactNode;
    actions?: ReactNode;
    fermable?: boolean;
};

export function Modale(props: ModaleProps) {
    const { open, onClose, title, beforeTitle,children, actions, fermable = true} = props;
    const dialog = useRef<HTMLDialogElement>(null);

    //showModal et close suivent la prop open
    useEffect(() => {
        const d = dialog.current;
        if (!d)
            return;
        if (open && !d.open)
            d.showModal();
        if (!open && d.open)
            d.close();
    }, [open]);

    //touche echap
    function annulation(e: SyntheticEvent<HTMLDialogElement>) {
        if (!fermable)
            e.preventDefault();
    }

    //si le navigateur la ferme alors qu'elle est bloquee, on la rouvre
    function fermeture() {
        if (fermable)
            onClose();
        else if (open)
            dialog.current?.showModal();
    }

    //clic sur le fond (pas sur le contenu) = fermer
    function clic(e: MouseEvent<HTMLDialogElement>) {
       if (fermable && e.target === e.currentTarget)
            onClose();
    }

    return (
        <dialog ref={dialog} className={styles.modale} onCancel={annulation} onClose={fermeture} onClick={clic}>
            <div className={styles.contenu}>
                {beforeTitle}
                <h2 className="typo-titre-2">{title}</h2>
                {children}
                {actions && <div className={styles.actions}>{actions}</div>}
            </div>
        </dialog>
    );
}
import { lazy, Suspense } from 'react';
import type { SceneTableProps } from './SceneTable';
import { chargerScene } from './chargerScene';


//lazy attend un export par défaut : on transforme l'export
const SceneTableReelle = lazy(() => chargerScene().then((m) => ({ default: m.SceneTable})));

//meme nom et meme props que la vrai scène : TablePage ne voit aucune dif
export function SceneTable(props: SceneTableProps) {
    return (
        <Suspense fallback={null}>
            <SceneTableReelle {...props}/>
        </Suspense>
    );
}
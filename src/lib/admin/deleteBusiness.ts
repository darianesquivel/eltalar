import { supabaseBrowser } from "../supabase/browser";

/**
 * Borra un negocio y después sus fotos del storage.
 *
 * Las URLs de las fotos se leen antes (la fila de business_photos cae en
 * cascada al borrar el negocio), pero el storage se limpia DESPUÉS: si el
 * borrado de la fila falla, no se pierden los archivos.
 *
 * Tira el error de Supabase si no se pudo borrar el negocio.
 */
export async function deleteBusiness(id: string) {
  const { data: photos } = await supabaseBrowser
    .from("business_photos")
    .select("url")
    .eq("business_id", id);

  const { error } = await supabaseBrowser
    .from("businesses")
    .delete()
    .eq("id", id);
  if (error) throw error;

  const marker = "/business-photos/";
  const paths = (photos ?? [])
    .map((p) => {
      const idx = p.url.indexOf(marker);
      return idx === -1
        ? null
        : decodeURIComponent(p.url.slice(idx + marker.length));
    })
    .filter((p): p is string => Boolean(p));

  if (paths.length > 0) {
    const { error: storageError } = await supabaseBrowser.storage
      .from("business-photos")
      .remove(paths);
    if (storageError) {
      // El negocio ya no existe: solo quedan archivos huérfanos en storage
      console.error("Error limpiando fotos del storage", storageError);
    }
  }
}

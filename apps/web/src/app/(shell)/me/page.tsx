import { redirect } from 'next/navigation';

/** `/me` is the start of "My work": it opens my tasks (reference alias). */
export default function MePage(): never {
  redirect('/me/tasks');
}

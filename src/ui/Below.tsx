/** Under the forest: the same thing in plain words, with its limits. */
export function Below() {
  return (
    <main className="below" id="how">
      <section>
        <h2>How it works</h2>
        <ol className="steps">
          <li><h3>Put in</h3><p>USDT goes from your wallet into Privacy Pools, a pool shared with other people. It earns interest on Aave while it is there.</p></li>
          <li><h3>Nest</h3><p>When the pool has checked your deposit, one private transaction buys Treasury bills and delivers them to a new address: your nest. Your wallet does not appear in it.</p></li>
          <li><h3>Take out</h3><p>Sell for USDT or send the T-bills themselves, to any address. You sign, a courier delivers, and it cannot change what you signed.</p></li>
        </ol>
      </section>
      <section>
        <h2>What the birdwatchers see</h2>
        <table>
          <thead><tr><th scope="col">When you</th><th scope="col">They see</th><th scope="col">They don’t see</th></tr></thead>
          <tbody>
            <tr><th scope="row">Put in</th><td data-col="They see">Your wallet, the amount, the time</td><td data-col="They don’t see">What you do with it next</td></tr>
            <tr><th scope="row">Nest</th><td data-col="They see">That someone in the pool bought T-bills, how many, and the new address</td><td data-col="They don’t see">That it was you</td></tr>
            <tr><th scope="row">Take out</th><td data-col="They see">The nest’s address, how much leaves it, and where it goes</td><td data-col="They don’t see">Your first wallet, unless you send it there</td></tr>
            <tr><th scope="row">Leave it</th><td data-col="They see">What the nest holds, at any time</td><td data-col="They don’t see">Whose nest it is</td></tr>
          </tbody>
        </table>
      </section>
      <section>
        <h2>Where the mist is thin</h2>
        <ul>
          <li>The pool is young and small. Timing and amounts can still give you away, so the app checks both before you nest and tells you.</li>
          <li>Taking back what is left in the pool after buying T-bills links your wallet to your nest. The app warns you before that.</li>
          <li>Birdwatchers are not the only ones who look. Our server and the BNB Chain node behind it answer for both your wallet and your nest, so they could link the two.</li>
          <li>Only the nest has the quantum-resistant lock. The pool uses today’s cryptography, so a future quantum computer might uncover old links.</li>
          <li>The T-bill token is SGOVon, issued by Ondo. It is not offered to US persons, trades around US market hours, and its price can fall.</li>
          <li>The nest contract is new and has not been audited. Start small.</li>
        </ul>
      </section>
      <footer>Hornbill is experimental software, not a bank and not investment advice.</footer>
    </main>
  );
}

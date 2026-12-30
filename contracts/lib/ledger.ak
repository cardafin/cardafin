//// What of the ledger's own types our contracts look at (Plutus V3), written out because the standard library is not reachable
//// offline, and the few questions they all ask.

use aiken/builtin.{length_of_bytearray, less_than_bytearray}

pub type Credential {
  VerificationKey(ByteArray)
  Script(ByteArray)
}

pub type Referenced {
  Inline(Credential)
  Pointer(Int, Int, Int)
}

pub type Address {
  payment: Credential,
  stake: Option<Referenced>,
}

pub type Value =
  Pairs<ByteArray, Pairs<ByteArray, Int>>

pub type Datum {
  NoDatum
  DatumHash(ByteArray)
  InlineDatum(Data)
}

pub type Output {
  address: Address,
  value: Value,
  datum: Datum,
  reference_script: Option<ByteArray>,
}

pub type OutputReference {
  transaction_id: ByteArray,
  output_index: Int,
}

pub type Input {
  output_reference: OutputReference,
  output: Output,
}

pub type Moment {
  Ever
  At(Int)
  Never
}

pub type Edge {
  moment: Moment,
  inclusive: Bool,
}

/// When the transaction counts. The network refuses it at any other time, so this is the only clock there is.
pub type Between {
  from: Edge,
  to: Edge,
}

/// Sixteen fields; those nobody looks at are left as they come.
pub type Transaction {
  inputs: List<Input>,
  reference_inputs: List<Input>,
  outputs: List<Output>,
  fee: Int,
  mint: Value,
  certificates: Data,
  withdrawals: Data,
  validity_range: Between,
  extra_signatories: List<ByteArray>,
  redeemers: Data,
  datums: Data,
  id: ByteArray,
  votes: Data,
  proposal_procedures: Data,
  current_treasury_amount: Data,
  treasury_donation: Data,
}

pub fn quantity(value: Value, policy: ByteArray, name: ByteArray) -> Int {
  when value is {
    [] -> 0
    [Pair(p, tokens), ..rest] ->
      if p == policy {
        of(tokens, name)
      } else {
        quantity(rest, policy, name)
      }
  }
}

fn of(tokens: Pairs<ByteArray, Int>, name: ByteArray) -> Int {
  when tokens is {
    [] -> 0
    [Pair(n, q), ..rest] ->
      if n == name {
        q
      } else {
        of(rest, name)
      }
  }
}

pub fn has(list: List<a>, x: a) -> Bool {
  when list is {
    [] -> False
    [y, ..rest] -> y == x || has(rest, x)
  }
}

pub fn any(list: List<a>, ok: fn(a) -> Bool) -> Bool {
  when list is {
    [] -> False
    [y, ..rest] -> ok(y) || any(rest, ok)
  }
}

/// All of it happens before `day`.
pub fn before(self: Transaction, day: Int) -> Bool {
  when self.validity_range.to.moment is {
    At(t) -> t <= day
    _ -> False
  }
}

/// All of it happens on `day` or later.
pub fn after(self: Transaction, day: Int) -> Bool {
  when self.validity_range.from.moment is {
    At(t) -> t >= day
    _ -> False
  }
}

/// One kind of token. ADA is the one without a policy and without a name.
pub type Token {
  policy: ByteArray,
  name: ByteArray,
}

/// Somebody gets so much of it, in an output that says for which contract it is: so one payment never counts for two. With nothing
/// tied to it that they would have to carry: no other token, and no script.
pub fn gets(
  self: Transaction,
  who: Address,
  token: Token,
  amount: Int,
  own: OutputReference,
) -> Bool {
  let mark: Data = own
  any(
    self.outputs,
    fn(o) {
      o.address == who && o.datum == InlineDatum(mark) && o.reference_script == None && only_of(
        o.value,
        token,
      ) && of_token(o.value, token) >= amount
    },
  )
}

/// This token and ADA, which no output is without, and no other.
fn only_of(value: Value, token: Token) -> Bool {
  expect [Pair(#"", _), ..tokens] = value
  when tokens is {
    [] -> True
    [Pair(policy, [Pair(name, _)])] ->
      policy == token.policy && name == token.name
    _ -> False
  }
}

pub fn of_token(value: Value, token: Token) -> Int {
  quantity(value, token.policy, token.name)
}

/// The same with everything there is: every token, however many, and all of the ADA.
pub fn gets_all(
  self: Transaction,
  who: Address,
  all: Value,
  own: OutputReference,
) -> Bool {
  let mark: Data = own
  any(
    self.outputs,
    fn(o) {
      o.address == who && o.datum == InlineDatum(mark) && o.reference_script == None && holds(
        o.value,
        all,
      )
    },
  )
}

/// Exactly these tokens, and at least this much ADA. More may be put in: the network asks for more when more is written down.
pub fn holds(value: Value, wanted: Value) -> Bool {
  expect [Pair(#"", [Pair(#"", has_ada)]), ..tokens] = value
  expect [Pair(#"", [Pair(#"", wants_ada)]), ..wants] = wanted
  has_ada >= wants_ada && tokens == wants
}

/// An address the network can pay, and not the contract's own. Anything can be written in a contract, also what is none, and what
/// is sent to either is stuck for ever.
pub fn payable(who: Address, now: Output) -> Bool {
  and {
    plain(who),
    is_hash(who.payment),
    who.payment != now.address.payment,
    when who.stake is {
      None -> True
      Some(Inline(stake)) -> is_hash(stake)
      Some(Pointer(_, _, _)) -> False
    },
  }
}

/// Written the way the network writes one. Nothing looks a contract's terms through by itself, and an address with something more in it
/// is like no address there is: nobody could ever be paid there.
fn plain(who: Address) -> Bool {
  who == Address {
    payment: again(who.payment),
    stake: when who.stake is {
      Some(Inline(stake)) -> Some(Inline(again(stake)))
      _ -> None
    },
  }
}

fn again(key: Credential) -> Credential {
  when key is {
    VerificationKey(hash) -> VerificationKey(hash)
    Script(hash) -> Script(hash)
  }
}

/// From a moment to ten years. A number can be as long as a book, and whoever has to write it down again pays for the room.
pub fn a_step(step: Int) -> Bool {
  step > 0 && step <= 315_360_000_000
}

/// `day` is no further away than anybody lives: money that waits for it is seen again.
pub fn in_sight(self: Transaction, day: Int) -> Bool {
  after(self, day - 1_576_800_000_000)
}

/// Written as a token is, with nothing more in it: whoever comes after would pay for that too.
pub fn a_token(token: Token) -> Bool {
  token == Token { policy: token.policy, name: token.name }
}

/// As long as a key is. Whoever comes after would pay for more.
pub fn a_key(key: ByteArray) -> Bool {
  length_of_bytearray(key) == 28
}

/// Nothing in it but ADA and these two.
pub fn nothing_else(value: Value, a: Token, b: Token) -> Bool {
  when value is {
    [] -> True
    [Pair(policy, names), ..rest] ->
      ( policy == #"" || known(policy, names, a, b) ) && nothing_else(
        rest,
        a,
        b,
      )
  }
}

fn known(
  policy: ByteArray,
  names: Pairs<ByteArray, Int>,
  a: Token,
  b: Token,
) -> Bool {
  when names is {
    [] -> True
    [Pair(name, _), ..rest] ->
      (
        policy == a.policy && name == a.name || policy == b.policy && name == b.name
      ) && known(policy, rest, a, b)
  }
}

fn is_hash(key: Credential) -> Bool {
  when key is {
    VerificationKey(hash) -> length_of_bytearray(hash) == 28
    Script(hash) -> length_of_bytearray(hash) == 28
  }
}

/// The contract as it is now.
pub fn here(inputs: List<Input>, own: OutputReference) -> Output {
  expect [i, ..rest] = inputs
  if i.output_reference == own {
    i.output
  } else {
    here(rest, own)
  }
}

/// It goes on in one output, with these tokens in it and no other. And it is the only one of its kind in the transaction.
pub fn goes_on(
  self: Transaction,
  now: Output,
  state: Data,
  value: Value,
) -> Bool {
  expect [next] = at(self.outputs, now.address)
  and {
    only(self.inputs, now.address, 0),
    next.datum == InlineDatum(state),
    holds(next.value, value),
    next.reference_script == None,
  }
}

/// And not more ADA than that.
pub fn same_ada(self: Transaction, now: Output, value: Value) -> Bool {
  expect [next] = at(self.outputs, now.address)
  quantity(next.value, #"", #"") == quantity(value, #"", #"")
}

fn at(outputs: List<Output>, address: Address) -> List<Output> {
  when outputs is {
    [] -> []
    [o, ..rest] ->
      if o.address == address {
        [o, ..at(rest, address)]
      } else {
        at(rest, address)
      }
  }
}

fn only(inputs: List<Input>, address: Address, seen: Int) -> Bool {
  when inputs is {
    [] -> seen == 1
    [i, ..rest] ->
      if i.output.address == address {
        only(rest, address, seen + 1)
      } else {
        only(rest, address, seen)
      }
  }
}

/// The same, with so much more of one token in it, or less. In the order the network keeps: by policy, then by name, and nothing of which there is none.
pub fn add(value: Value, token: Token, more: Int) -> Value {
  when value is {
    [] -> [Pair(token.policy, [Pair(token.name, more)])]
    [Pair(policy, names), ..rest] ->
      if policy == token.policy {
        when add_name(names, token.name, more) is {
          [] -> rest
          left -> [Pair(policy, left), ..rest]
        }
      } else if less_than_bytearray(token.policy, policy) {
        [Pair(token.policy, [Pair(token.name, more)]), ..value]
      } else {
        [Pair(policy, names), ..add(rest, token, more)]
      }
  }
}

fn add_name(
  names: Pairs<ByteArray, Int>,
  name: ByteArray,
  more: Int,
) -> Pairs<ByteArray, Int> {
  when names is {
    [] -> [Pair(name, more)]
    [Pair(n, q), ..rest] ->
      if n == name {
        if q + more == 0 {
          rest
        } else {
          [Pair(n, q + more), ..rest]
        }
      } else if less_than_bytearray(name, n) {
        [Pair(name, more), ..names]
      } else {
        [Pair(n, q), ..add_name(rest, name, more)]
      }
  }
}

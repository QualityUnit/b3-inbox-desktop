//! Numeric operations only. The caller owns text, account scope and persistence.
pub mod network;
pub mod lease;
#[cfg(target_arch = "wasm32")]
mod wasm;

#[derive(Default)]
pub struct Index {
    lists: Vec<Vec<(usize, f64)>>,
    norms: Vec<f64>,
    scale: Vec<f64>,
    done: bool,
}
impl Index {
    /// Each row contains distinct, densely interned terms and positive TF weights.
    pub fn add(&mut self, features: impl Iterator<Item = (usize, f64)>) {
        assert!(!self.done);
        let id = self.norms.len();
        self.norms.push(0.);
        for (term, weight) in features {
            assert!(term <= self.lists.len() && weight.is_finite() && weight > 0.);
            if term == self.lists.len() {
                self.lists.push(Vec::new())
            }
            self.lists[term].push((id, weight));
        }
    }
    pub fn finish(&mut self) {
        assert!(!self.done);
        for list in &mut self.lists {
            let w = 1. + ((1 + self.norms.len()) as f64 / (1 + list.len()) as f64).ln();
            self.scale.push(w);
            for (id, v) in list {
                *v *= w;
                self.norms[*id] += *v * *v;
            }
        }
        self.done = true;
    }
    pub fn nearest(&self, query: impl Iterator<Item = (usize, f64)>) -> Vec<(usize, f64)> {
        assert!(self.done);
        let mut scores = vec![0.; self.norms.len()];
        let mut hits = Vec::new();
        let mut norm = 0.;
        for (term, weight) in query {
            let Some(list) = self.lists.get(term) else {
                continue;
            };
            let w = weight * self.scale[term];
            norm += w * w;
            for &(id, v) in list {
                if scores[id] == 0. {
                    hits.push((id, 0.));
                }
                scores[id] += w * v;
            }
        }
        for (id, score) in &mut hits {
            *score = scores[*id] / (norm * self.norms[*id]).sqrt()
        }
        // Stable ties preserve the first matching query term and then insertion order.
        hits.sort_by(|a, b| b.1.total_cmp(&a.1));
        hits.truncate(300);
        hits
    }
}
/// Same first-center assignment as the desktop LSA fallback. Zero means ungrouped.
pub fn assign(data: &[f64], width: usize) -> Vec<usize> {
    assert!((1..=24).contains(&width) && data.len() % width == 0);
    let mut centers: Vec<&[f64]> = Vec::new();
    data.chunks_exact(width)
        .map(|row| {
            if row.iter().map(|x| x * x).sum::<f64>() < 0.64 {
                return 0;
            }
            let mut best = 0;
            let mut high = 0.67;
            for (i, c) in centers.iter().enumerate() {
                let score = row.iter().zip(*c).fold(0., |s, (a, b)| s + a * b);
                if score > high {
                    best = i + 1;
                    high = score;
                }
            }
            if best == 0 && centers.len() < 200 {
                centers.push(row);
                best = centers.len();
            }
            best
        })
        .collect()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stable_and_bounded() {
        let mut idx = Index::default();
        for _ in 0..400 {
            idx.add([(0, 1.)].into_iter())
        }
        idx.finish();
        let hits = idx.nearest([(0, 1.)].into_iter());
        assert_eq!(hits.len(), 300);
        assert_eq!(hits[299], (299, 1.));
        assert!(idx.nearest([(1, 1.)].into_iter()).is_empty());
    }
    #[test]
    fn grouping() {
        assert_eq!(assign(&[0., 0., 1., 0., 0., 1., 1., 0.], 2), [0, 1, 2, 1]);
    }
}

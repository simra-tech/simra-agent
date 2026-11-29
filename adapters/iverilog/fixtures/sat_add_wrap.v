// The saturating adder of sat_add.v with one fault: the sum is not limited at the lower bound (it wraps).
module sat_add (
    input  wire              clk,
    input  wire              rst_n,
    input  wire signed [7:0] a,
    input  wire signed [7:0] b,
    output reg  signed [7:0] y,
    output reg               ovf
);
    wire signed [8:0] sum = a + b;
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            y <= 0; ovf <= 0;
        end else if (sum > 9'sd127) begin
            y <= 8'sd127; ovf <= 1;
        end else begin
            y <= sum[7:0]; ovf <= 0;
        end
    end
endmodule
